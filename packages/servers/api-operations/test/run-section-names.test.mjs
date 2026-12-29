import { RecordProgress } from "../dist/src/runs/progress.js";
import assert from "node:assert/strict";
import test from "node:test";
import { ownerKey } from "@spotultra/server-core";
import { operationHandlers } from "../dist/src/server/operations.js";
import { createRunner } from "./support/runtime.mjs";
import { createRunStore } from "../dist/src/runs/index.js";
import { createRunFactory } from "../dist/src/runs/run-creation.js";
import { runsConfig } from "../dist/src/runs/config.js";
import { answered } from "./support/driver.mjs";
import { corpusRuntime, signal } from "./support/corpus.mjs";
import { fakeService } from "./support/service.mjs";
import { settledRun, targetRows, writeRows } from "./support/runs.mjs";
import { rowsOf } from "./support/plan-groups.mjs";

const entriesOf = (value) => Array.isArray(value) ? value : rowsOf(value, "id");
import { context, fakeInvoker, listHandlers, planningCorpus } from "./fixtures/chains.mjs";

test("run status and paged reads use the same configured item and unfinished collection names", async (t) => {
  const now = () => 100;
  const deps = { corpus: planningCorpus(), invoker: fakeInvoker(listHandlers()), store: createRunStore(now), now };
  const runner = createRunner(deps);
  t.after(() => runner.close());
  const factory = createRunFactory(deps, now);
  const runtime = { runner, invocation: async () => context };
  const call = (request) => operationHandlers.operation_run(runtime, request, new AbortController().signal);
  const keys = runsConfig.members.sections;
  const defaults = { ...keys };
  t.after(() => Object.assign(keys, defaults));
  const computed = await factory.plan({ goal: { operations: ["fabric/2"] } });
  for (const stage of ["ordinary", "files", "records"]) {
    const run = deps.store.create(ownerKey(context), (id) => factory.fresh(id, ownerKey(context), undefined, computed, {}));
    const names = Array.from({ length: runsConfig.limits.max_names + 1 }, (_, index) => `item ${index + 1}`);
    const goal = run.plan.steps.find((step) => step.role === "goal").key;
    run.items = names.map((name, index) => ({ name, index, identity: name, steps: new Map([[goal, { outcome: "refused" }]]) }));
    const review = { phase: "review", cursor: 0, reviewed: [], approved: new Map(), progress: new RecordProgress() };
    if (stage === "records") run.recordRun = review;
    if (stage === "files") run.fileRun = { ...review, totalBytes: 0 };
    Object.assign(keys, defaults);
    const original = await call({ run_id: run.id, status: true });
    Object.assign(keys, { items: "fixture_items", not_completed: "fixture_unfinished" });
    const status = await call({ run_id: run.id, status: true });
    for (const name of ["items", "not_completed"]) {
      const page = await call({ run_id: run.id, read: { [name]: true, offset: 1, limit: 1 } });
      assert.equal(page.total, names.length);
      assert.equal(Object.hasOwn(page, name), false);
      assert.equal(Object.hasOwn(status, name), false);
      assert.deepEqual(status[keys[name]], original[name]);
      assert.deepEqual(page[keys[name]].map((entry) => entry.item), [names[1]]);
    }
    assert.deepEqual([entriesOf(original.items).map((entry) => entry.item), original.not_completed.map((entry) => entry.item)], [names.slice(0, -1), names.slice(-1)], `${stage}: each unfinished item is stated once, on its row or in not_completed`);
  }
});

test("confirmation status and its read page serialize the configured collection names", async (t) => {
  const runtime = await corpusRuntime(t, fakeService());
  const { goal, answers } = await answered(runtime, ["power-bi/195"], { set: false });
  const before = await settledRun(runtime, { goal, answers }, signal);
  assert.equal(before.status, "needs_confirmation");
  assert.ok(writeRows(before).length && targetRows(before).length);
  const page = () => settledRun(runtime, { run_id: before.run_id, read: { confirmation: true } }, signal);
  const originalPage = await page();
  const sections = runsConfig.members.sections;
  const defaults = { ...sections };
  t.after(() => Object.assign(sections, defaults));
  Object.assign(sections, { writes: "fixture_writes", targets: "fixture_targets" });
  const after = await settledRun(runtime, { run_id: before.run_id, status: true }, signal);
  for (const name of ["writes", "targets"]) {
    assert.deepEqual(after.confirmation[sections[name]], before.confirmation[name]);
    assert.equal(Object.hasOwn(after.confirmation, name), false);
  }
  const changedPage = await page();
  assert.deepEqual(changedPage[sections.writes], originalPage.writes);
  assert.equal(Object.hasOwn(changedPage, "writes"), false);
  assert.equal(after.confirmation.digest, before.confirmation.digest);
});
