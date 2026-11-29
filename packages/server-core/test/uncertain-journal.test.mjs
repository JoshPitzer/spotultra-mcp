import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createUncertainWrites } from "../dist/src/storage/uncertain-writes.js";
import { writeKey } from "../dist/src/execution/uncertain.js";
import settings from "../config/storage/uncertain-writes.json" with { type: "json" };

const context = { tenant_id: "fixture-tenant", account_id: "fixture-account" };
const other = { ...context, tenant_id: "another-tenant" };
const key = writeKey("fabric/196", { method: "POST", url: "https://example.invalid/item", headers: {}, body: { name: "private fixture name" } });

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
  assert.equal((await stat(file)).mode & 0o077, 0);
  const bytes = await readFile(file);
  assert.ok(!bytes.includes("fixture-account"));
  assert.ok(!bytes.includes("private fixture name"));
});
