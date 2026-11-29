import assert from "node:assert/strict";
import test from "node:test";
import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createApiOperationsRuntime } from "../dist/src/index.js";
import { operationHandlers } from "../dist/src/server/operations.js";
import { context, corpusRoot, json, signal } from "./support/corpus.mjs";

const day = 86400000;

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "run-retention-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const runs = join(dir, "runs"), user = join(dir, "user");
  await mkdir(user);
  const settings = join(user, "run-retention.json");
  const start = async () => createApiOperationsRuntime({
    corpus_root: corpusRoot, downloads_root: join(dir, "downloads"), user_root: user, runs_root: runs,
    invocation: async () => context, credentials: { acquire: async () => "test-token" },
    fetch: async (url, init) => {
      assert.equal(init.method, "GET");
      assert.equal(new URL(url).pathname, "/v1/workspaces");
      return json({ value: [] });
    },
  });
  return { runs, settings, start };
}

async function shutdown(api, root, id) {
  await api.close();
  const folder = join(root, id);
  for (let attempt = 0; attempt < 200; attempt++) {
    if (!(await readdir(folder)).includes("holder.json")) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.fail("The first server did not release the run folder");
}

async function finish(api) {
  const goal = { operations: ["fabric/106"], need: { said: "List Fabric workspaces" } };
  const plan = await operationHandlers.operation_plan(api, { goal, answers: {} }, signal);
  const run = await operationHandlers.operation_run(api, { goal, answers: {}, plan_sha256: plan.plan_sha256 }, signal);
  assert.equal(run.status, "completed");
  return run.run_id;
}

for (const [label, setting, days] of [["default", undefined, 30], ["short", 0.5, 0.5], ["long", 90, 90]]) {
  test(label + " retention is measured from completion in the running server", async (t) => {
    let time = Date.now();
    t.mock.method(Date, "now", () => time);
    const { runs, settings, start } = await fixture(t);
    if (setting !== undefined) await writeFile(settings, JSON.stringify({ days: setting }));
    const api = await start();
    try {
      const id = await finish(api);
      const status = () => operationHandlers.operation_run(api, { run_id: id, status: true }, signal);
      time += days * day - 1;
      assert.equal((await status()).status, "completed");
      await access(join(runs, id, "progress.jsonl"));
      time++;
      await assert.rejects(status(), { code: "run_unknown" });
      assert.ok(!(await readdir(runs)).includes(id));
    } finally { await api.close(); }
  });
}

test("changed retention applies to existing records on restart and invalid settings preserve the history", async (t) => {
  let time = Date.now();
  t.mock.method(Date, "now", () => time);
  const { runs, settings, start } = await fixture(t);
  const first = await start();
  const id = await finish(first);
  await shutdown(first, runs, id);
  const record = join(runs, id, "run.json");
  const original = await readFile(record, "utf8");
  time += 90 * day;
  for (const value of ["{", "{}", '{"days":-1}', '{"days":null}', '{"days":"30"}', '{"day":0}']) {
    await writeFile(settings, value);
    await assert.rejects(start(), { code: "run_retention_invalid" });
    assert.equal(await readFile(record, "utf8"), original);
  }
  await writeFile(settings, '{"days":"forever"}');
  const kept = await start();
  try {
    assert.equal((await operationHandlers.operation_run(kept, { run_id: id, status: true }, signal)).status, "completed");
  } finally { await shutdown(kept, runs, id); }
  await writeFile(settings, '{"days":0}');
  const immediate = await start();
  try { assert.ok(!(await readdir(runs)).includes(id)); }
  finally { await immediate.close(); }
});

test("immediate cleanup keeps a run that is waiting for approval, including after restart", async (t) => {
  let time = Date.now();
  t.mock.method(Date, "now", () => time);
  const { runs, settings, start } = await fixture(t);
  await writeFile(settings, '{"days":0}');
  const goal = { operations: ["fabric/107"], need: { said: "Create a workspace named Retention demo" } };
  const answers = { "g1/body:displayName": { from: "person", said: "Retention demo", value: "Retention demo" } };
  const api = await start();
  const plan = await operationHandlers.operation_plan(api, { goal, answers }, signal);
  assert.ok(plan.runnable, JSON.stringify(plan));
  const pending = await operationHandlers.operation_run(api, { goal, answers, plan_sha256: plan.plan_sha256 }, signal);
  assert.equal(pending.status, "needs_confirmation");
  time += 365 * day;
  await shutdown(api, runs, pending.run_id);
  const again = await start();
  try {
    assert.equal((await operationHandlers.operation_run(again, { run_id: pending.run_id, status: true }, signal)).status, "needs_confirmation");
    await access(join(runs, pending.run_id, "run.json"));
  } finally { await again.close(); }
});

test("restoring an older finished record without a stop timestamp preserves its original deadline", async (t) => {
  let time = Date.now();
  t.mock.method(Date, "now", () => time);
  const { runs, start } = await fixture(t);
  const api = await start();
  const id = await finish(api);
  await shutdown(api, runs, id);
  const file = join(runs, id, "run.json");
  const record = JSON.parse(await readFile(file, "utf8"));
  delete record.stopped_at;
  await writeFile(file, JSON.stringify(record));
  time += 29 * day;
  const again = await start();
  assert.equal((await operationHandlers.operation_run(again, { run_id: id, status: true }, signal)).status, "completed");
  await shutdown(again, runs, id);
  time += day;
  const last = await start();
  try { assert.ok(!(await readdir(runs)).includes(id)); }
  finally { await last.close(); }
});
