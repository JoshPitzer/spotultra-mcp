import assert from "node:assert/strict";
import test from "node:test";
import { tableRows } from "./support/runs.mjs";
import { RecordProgress, updateRecordProgress } from "../dist/src/runs/progress.js";
import { createRunFactory } from "../dist/src/runs/run-creation.js";
import { runsConfig } from "../dist/src/runs/config.js";
import { runView } from "../dist/src/runs/view.js";
import { createRunStore } from "../dist/src/runs/index.js";
import { fakeInvoker, listHandlers, planningCorpus } from "./fixtures/chains.mjs";

function fixture() {
  const items = [2, 3, 1].map((size, index) => ({
    index, name: `Record ${index}`, setRef: "selected", steps: new Map(),
    batch: { records: Array(size).fill(null), identities: [], names: [] },
  }));
  const progress = new RecordProgress();
  const run = {
    status: "paused", items,
    plan: { set: { once: ["shared"] }, steps: [
      { key: "g1", role: "goal", repeat: "selected" },
      { key: "g2", role: "goal", repeat: "selected" },
      { key: "shared", role: "goal" },
      { key: "other", role: "goal", repeat: "other" },
      { key: "lookup", role: "lookup", repeat: "selected" },
    ] },
    recordRun: { progress },
  };
  return { run, items, progress };
}

test("progress readers cannot consume pending changes or mutate the owner's counts", () => {
  const { run, items, progress } = fixture();
  updateRecordProgress(run);
  const initial = progress.snapshot(2);
  assert.deepEqual(initial.counts, {
    records: { not_started: 3 }, targets: { not_started: 6 },
    steps: { g1: { not_started: 3 }, g2: { not_started: 3 } },
  });
  assert.deepEqual(initial.unfinished, items.slice(0, 2));
  assert.equal(initial.unfinishedCount, 3);
  items[0].steps.set("g1", { outcome: "completed" });
  items[0].steps.set("g2", { outcome: "accepted" });
  progress.changed(items[0]);
  assert.deepEqual(progress.snapshot(2), initial);
  assert.deepEqual(progress.snapshot(2), initial);
  initial.counts.records.not_started = 100;
  initial.counts.steps.g1.not_started = 100;
  initial.counts.targets.not_started = 100;
  initial.unfinished.pop();
  updateRecordProgress(run);
  const current = progress.snapshot(2);
  assert.deepEqual(current.counts, {
    records: { not_started: 2, accepted: 1 }, targets: { not_started: 4, accepted: 2 },
    steps: { g1: { not_started: 2, completed: 1 }, g2: { not_started: 2, accepted: 1 } },
  });
  assert.deepEqual(current.unfinished, items.slice(1));
  assert.equal(current.unfinishedCount, 2);
});

test("progress retains in-flight, status-transition, and unfinished ordering semantics", () => {
  const { run, items, progress } = fixture();
  updateRecordProgress(run);
  run.in_flight = { item: items[0], step: "g1" };
  updateRecordProgress(run);
  assert.deepEqual(progress.snapshot(3).counts.records, { not_started: 2, in_progress: 1 });
  items[0].steps.set("g1", { outcome: "completed" });
  items[0].steps.set("g2", { outcome: "completed" });
  run.in_flight = { item: items[1], step: "g1" };
  updateRecordProgress(run);
  assert.deepEqual(progress.snapshot(3).counts.records, { not_started: 1, completed: 1, in_progress: 1 });
  assert.deepEqual(progress.snapshot(3).unfinished, items.slice(1));
  delete run.in_flight;
  items[0].steps.set("g2", { outcome: "failed" });
  progress.changed(items[0]);
  updateRecordProgress(run);
  assert.deepEqual(progress.snapshot(3).unfinished, [items[1], items[2], items[0]]);
  run.status = "stopped";
  updateRecordProgress(run);
  const stopped = progress.snapshot(3);
  assert.deepEqual(stopped.counts.records, { failed: 1, not_sent: 2 });
  assert.deepEqual(stopped.counts.targets, { failed: 2, not_sent: 4 });
  assert.deepEqual(stopped.unfinished, items);
  run.once = { name: "", index: 0, steps: new Map() };
  run.in_flight = { item: run.once, step: "shared" };
  updateRecordProgress(run);
  assert.deepEqual(progress.snapshot(3), stopped);
  run.recordRun = { progress: new RecordProgress() };
  updateRecordProgress(run);
  assert.deepEqual(run.recordRun.progress.snapshot(3), stopped);
});

test("hidden progress retains changes through confirmation and discard boundaries", () => {
  const { run, items, progress } = fixture();
  run.confirmation = {};
  updateRecordProgress(run);
  assert.deepEqual(progress.snapshot(3).counts.records, {});
  run.sent = true;
  updateRecordProgress(run);
  assert.deepEqual(progress.snapshot(3).counts.records, { not_started: 3 });
  run.sent = false;
  items[0].steps.set("g1", { outcome: "failed" });
  progress.changed(items[0]);
  updateRecordProgress(run);
  assert.deepEqual(progress.snapshot(3).counts.records, { not_started: 3 });
  delete run.confirmation;
  run.discarded = 3;
  updateRecordProgress(run);
  assert.deepEqual(progress.snapshot(3).counts.records, { not_started: 3 });
  delete run.discarded;
  updateRecordProgress(run);
  assert.deepEqual(progress.snapshot(3).counts.records, { not_started: 2, failed: 1 });
});

test("rendering reads prepared progress and leaves execution changes for the progress owner", async () => {
  const deps = { corpus: planningCorpus(), invoker: fakeInvoker(listHandlers()), store: createRunStore() };
  const factory = createRunFactory(deps);
  const computed = await factory.plan({ goal: { operations: ["fabric/2"] } });
  const run = factory.fresh("progress-fixture", "owner", undefined, computed, {});
  run.status = "paused";
  run.items = ["first", "second"].map((name, index) => ({ name, index, steps: new Map() }));
  run.recordRun = { phase: "review", cursor: 0, reviewed: [], approved: new Map(), progress: new RecordProgress() };
  const view = () => runView(run, deps, 0);
  updateRecordProgress(run);
  const before = view();
  const step = run.plan.steps.find((step) => step.role === "goal").key;
  run.items[0].steps.set(step, { outcome: "refused" });
  run.recordRun.progress.changed(run.items[0]);
  assert.deepEqual(view().counts, before.counts);
  assert.deepEqual(view().counts, before.counts);
  updateRecordProgress(run);
  const after = view();
  assert.deepEqual(after.counts.records, { not_started: 1, refused: 1 });
  assert.deepEqual([tableRows(after.items, "item").map((item) => item.item), after.not_completed_count, after.not_completed], [["first", "second"], 2, undefined]);
  assert.deepEqual(view(), after);
  run.items[0].steps.get(step).note = "x".repeat(runsConfig.limits.record_batch.manifest_page_bytes);
  const bounded = view();
  assert.equal(bounded.not_completed_count, 2);
  assert.deepEqual([tableRows(bounded.items, "item").map((item) => item.item), bounded.not_completed.map((item) => item.item)], [["first"], ["second"]]);
  const page = runView(run, deps, 0, { not_completed: true, offset: 1, limit: 1 });
  assert.equal(page.total, 2);
  assert.equal(page.offset, 1);
  assert.deepEqual(page.not_completed.map((item) => item.item), ["second"]);
});
