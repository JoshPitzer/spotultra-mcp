import assert from "node:assert/strict";
import test from "node:test";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { createUncertainWrites } from "../dist/src/storage/uncertain-writes.js";
import { writeKey } from "../dist/src/execution/uncertain.js";
import settings from "../config/storage/uncertain-writes.json" with { type: "json" };

const context = { tenant_id: "fixture-tenant", account_id: "fixture-account" };
const other = { ...context, tenant_id: "another-tenant" };
const key = writeKey("fabric/196", { method: "POST", url: "https://example.invalid/item", headers: {}, body: { name: "private fixture name" } });
const stress = { processes: 8, most_operations: 100, least_operations: 1, calibration_operations: 10, timeout_fraction: 0.25 };

async function directory(t) {
  const dir = await mkdtemp(join(tmpdir(), "journal-contention-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const journal = createUncertainWrites(dir);
  journal.get(context, "initialize");
  journal.close();
  return dir;
}

async function worker(t, mode, dir, id = "EXCLUSIVE") {
  const child = spawn(process.execPath, [fileURLToPath(new URL("fixtures/journal-worker.mjs", import.meta.url)), mode, dir, id], { stdio: ["ignore", "ignore", "pipe", "ipc"] });
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", chunk => { stderr += chunk; });
  const exited = once(child, "exit");
  t.after(async () => { if (child.exitCode === null && child.signalCode === null) child.kill(); await exited; });
  const ready = once(child, "message");
  await Promise.race([ready, exited.then(() => { throw new Error(stderr || "worker exited before ready"); })]);
  return { child, exited: exited.then(([code]) => { assert.equal(code, 0, stderr); }) };
}

async function affordableOperations(t, dir) {
  const probe = await worker(t, "stress", dir, "calibration");
  const reply = once(probe.child, "message");
  const start = performance.now();
  probe.child.send({ operations: stress.calibration_operations });
  const [{ completed }] = await reply;
  const each = (performance.now() - start) / stress.calibration_operations;
  assert.equal(completed, stress.calibration_operations);
  await probe.exited;
  const budget = settings.busy_timeout_ms * stress.timeout_fraction;
  return Math.max(stress.least_operations, Math.min(stress.most_operations, Math.floor(budget / (stress.processes * each))));
}

test("short locks are waited out during initialization, lookup, begin and settlement", async (t) => {
  const dir = await directory(t);
  for (const phase of ["initialize", "lookup", "begin", "settle"]) {
    await t.test(phase, async (t) => {
      const journal = createUncertainWrites(dir);
      t.after(() => journal.close());
      if (phase !== "initialize") journal.get(context, key);
      const token = phase === "settle" ? journal.begin(context, key) : undefined;
      const lock = await worker(t, "lock", dir, phase === "begin" || phase === "settle" ? "IMMEDIATE" : "EXCLUSIVE");
      lock.child.send({ delay: 100 });
      if (phase === "settle") journal.settle(context, key, token, false);
      else if (phase === "begin") {
        const issued = journal.begin(context, key);
        journal.settle(context, key, issued, false);
      } else assert.equal(journal.get(context, key), undefined);
      await lock.exited;
      assert.equal(journal.get(context, key), undefined);
    });
  }
});

test("lock timeout reports safe diagnostics and a failed settlement retains the durable guard", async (t) => {
  const dir = await directory(t);
  const journal = createUncertainWrites(dir);
  const token = journal.begin(context, key);
  const lock = await worker(t, "lock", dir, "IMMEDIATE");
  const start = performance.now();
  assert.throws(() => journal.settle(context, key, token, false), (error) => {
    assert.equal(error.code, "write_journal_busy");
    assert.equal(error.details.storage_operation, "settle");
    assert.equal(error.details.sqlite_code, 5);
    assert.equal(error.details.retry_after_ms, settings.retry_after_ms);
    assert.ok(!JSON.stringify(error.details).includes(dir));
    return true;
  });
  assert.ok(performance.now() - start >= settings.busy_timeout_ms - 100);
  assert.ok(performance.now() - start < settings.busy_timeout_ms + 3000);
  lock.child.send({});
  await lock.exited;
  journal.close();
  const reopened = createUncertainWrites(dir);
  try {
    assert.deepEqual(reopened.get(context, key), { token, active: true });
    assert.throws(() => reopened.begin(context, key), { code: "write_outcome_uncertain" });
  } finally { reopened.close(); }
});

test("eight simultaneous processes can complete unrelated journal operations", async (t) => {
  const dir = await directory(t);
  const operations = await affordableOperations(t, dir);
  const workers = await Promise.all(Array.from({ length: stress.processes }, (_, id) => worker(t, "stress", dir, String(id))));
  const replies = workers.map(({ child }) => once(child, "message"));
  for (const { child } of workers) child.send({ operations });
  for (const [reply] of await Promise.all(replies)) assert.equal(reply.completed, operations);
  await Promise.all(workers.map(worker => worker.exited));
});

test("simultaneous claims for the same request permit only one sender", async (t) => {
  const dir = await directory(t);
  const workers = await Promise.all(Array.from({ length: 2 }, () => worker(t, "race", dir)));
  const replies = workers.map(({ child }) => once(child, "message"));
  for (const { child } of workers) child.send({});
  const results = (await Promise.all(replies)).map(([reply]) => reply);
  assert.equal(results.filter(reply => reply.acquired).length, 1);
  assert.ok(["write_outcome_uncertain", "retry_confirmation_invalid"].includes(results.find(reply => !reply.acquired).code));
  for (const { child } of workers) child.send({});
  await Promise.all(workers.map(worker => worker.exited));
});

test("invalid database contents are reported as corruption without exposing paths or contents", async (t) => {
  const dir = await directory(t);
  await writeFile(join(dir, settings.directory, settings.file), "private fixture data is not a SQLite database");
  const journal = createUncertainWrites(dir);
  try {
    assert.throws(() => journal.get(context, key), (error) => {
      assert.equal(error.code, "write_journal_corrupt");
      assert.equal(error.details.sqlite_code, 26);
      assert.equal(error.details.storage_operation, "initialize");
      assert.ok(!JSON.stringify(error.details).includes(dir));
      assert.ok(!JSON.stringify(error.details).includes("private fixture"));
      return true;
    });
  } finally { journal.close(); }
});

test("10,001 later outcomes leave earlier uncertainty and its consent intact", () => {
  const journal = createUncertainWrites();
  try {
    const first = journal.begin(context, key);
    journal.settle(context, key, first, true);
    for (let i = 0; i < 10001; i++) {
      const k = String(i), token = journal.begin(context, k);
      journal.settle(context, k, token, true);
    }
    assert.equal(journal.get(context, key).token, first);
    assert.equal(journal.get(other, key), undefined);
    assert.throws(() => journal.begin(context, key), { code: "write_outcome_uncertain" });
  } finally { journal.close(); }
});

test("another process can recover an interrupted send but cannot override a live send", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "write-outcomes-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const module = new URL("../dist/src/storage/uncertain-writes.js", import.meta.url).href;
  const child = spawnSync(process.execPath, ["--input-type=module", "-e",
    'const {createUncertainWrites} = await import(process.argv[1]); const s = createUncertainWrites(process.argv[2]); console.log(s.begin(JSON.parse(process.argv[3]),process.argv[4]));',
    module, dir, JSON.stringify(context), key], { encoding: "utf8" });
  assert.equal(child.status, 0, child.stderr);
  const token = child.stdout.trim();
  const journal = createUncertainWrites(dir), second = createUncertainWrites(dir);
  try {
    const abandoned = journal.get(context, key);
    assert.deepEqual(abandoned, { token, active: false });
    const retry = journal.begin(context, key, token);
    assert.equal(second.get(context, key).active, true);
    assert.throws(() => second.begin(context, key, retry), { code: "write_outcome_uncertain" });
    journal.settle(context, key, retry, false);
    assert.equal(second.get(context, key), undefined);
    assert.throws(() => second.begin(context, key, token), { code: "retry_confirmation_invalid" });
  } finally { journal.close(); second.close(); }
  const file = join(dir, settings.directory, settings.file);
  if (process.platform !== "win32") assert.equal((await stat(file)).mode & 0o077, 0);
  const bytes = await readFile(file);
  assert.ok(!bytes.includes("fixture-account"));
  assert.ok(!bytes.includes("private fixture name"));
});
