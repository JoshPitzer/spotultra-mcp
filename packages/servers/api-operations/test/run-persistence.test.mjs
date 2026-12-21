import assert from "node:assert/strict";
import test from "node:test";
import { runView } from "../dist/src/runs/view.js";
import { runsConfig } from "../dist/src/runs/config.js";
import { createRunPersistence } from "../dist/src/runs/persistence.js";
import { createRunFactory } from "../dist/src/runs/run-creation.js";
import { createRunStore } from "../dist/src/runs/store.js";
import { context, fakeInvoker, listHandlers, planningCorpus } from "./fixtures/chains.mjs";

function setup() {
  const events = [];
  const now = () => 100;
  const store = { ...createRunStore(now) };
  const deps = { store, corpus: planningCorpus(), invoker: fakeInvoker(listHandlers()) };
  const factory = createRunFactory(deps);
  const saved = {
    record: {
      run_id: "saved", owner: "owner", goal: { operations: ["power-bi/12"] },
      answers: { "g1/path_parameters:groupId": { match: { name: "ABC" } }, "g1/path_parameters:reportId": { set: "all" } },
      projection: {}, plan_sha256: "changed", status: "needs_confirmation", written_at: 0,
    },
    tokens: {}, reads: [], lines: [],
  };
  const disk = {
    load: async () => { events.push("load"); return saved; },
    hold: async () => { events.push("hold"); return true; },
    release: async () => { events.push("release"); },
    record: async (id, snapshot) => { events.push("record"); snapshot(); },
  };
  const adopt = store.adopt;
  store.adopt = (...args) => { events.push("adopt"); return adopt(...args); };
  deps.disk = disk;
  const persistence = createRunPersistence(deps, now, async () => {}, {
    ...factory, plan: async (...args) => { events.push("plan"); return factory.plan(...args); },
  });
  return { events, disk, saved, persistence };
}

test("concurrent loads rebuild once and save the stopped recovery before adoption", async () => {
  const { events, persistence } = setup();
  const [first, second] = await Promise.all([persistence.held("saved", "owner", context), persistence.held("saved", "owner", context)]);
  assert.equal(first, second);
  assert.equal(first.status, "stopped");
  assert.equal(first.stop.reason, "plan_changed");
  assert.equal(first.stopped_at, 100);
  assert.deepEqual(events, ["load", "hold", "load", "plan", "record", "adopt"]);
  assert.equal(persistence.canUnload(first), true);
});

test("ownership is verified both before and after taking the disk hold", async (t) => {
  for (const changedAfterHold of [false, true]) await t.test(String(changedAfterHold), async () => {
    const { events, disk, saved, persistence } = setup();
    if (changedAfterHold) disk.hold = async () => { events.push("hold"); saved.record.owner = "other"; return true; };
    else saved.record.owner = "other";
    assert.equal(await persistence.held("saved", "owner", context), undefined);
    assert.deepEqual(events, changedAfterHold ? ["load", "hold", "load", "release"] : ["load"]);
  });
});

test("a failed recovery releases its hold and can retry without adopting an unsaved run", async () => {
  const { events, disk, persistence } = setup();
  const record = disk.record;
  const failure = new Error("checkpoint failed");
  disk.record = async () => { events.push("failed record"); throw failure; };
  await assert.rejects(persistence.held("saved", "owner", context), (error) => error === failure);
  assert.deepEqual(events, ["load", "hold", "load", "plan", "failed record", "release"]);
  disk.record = record;
  events.length = 0;
  const run = await persistence.held("saved", "owner", context);
  assert.deepEqual(events, ["load", "hold", "load", "plan", "record", "adopt"]);
  const gate = Promise.withResolvers();
  disk.record = async (id, snapshot) => { snapshot(); await gate.promise; };
  const pending = persistence.persist(run);
  assert.equal(persistence.canUnload(run), false);
  gate.resolve();
  await pending;
  assert.equal(persistence.canUnload(run), true);
  for (const field of ["busy", "in_flight"]) {
    run[field] = true;
    assert.equal(persistence.canUnload(run), false);
    run[field] = false;
  }
  run.confirmed.set("approval", {});
  assert.equal(persistence.canUnload(run), false);
});

async function snapshotFixture() {
  const deps = { store: createRunStore(() => 100), corpus: planningCorpus(), invoker: fakeInvoker(listHandlers()) };
  const factory = createRunFactory(deps);
  const computed = await factory.plan({ goal: { operations: ["fabric/2"] } });
  const run = factory.fresh("snapshot", "owner", undefined, computed, {});
  run.plan = { ...run.plan, steps: [{ key: "g1", operation: "fabric/2", name: "Read", role: "goal", effect: "read" }], inputs: [], lists: {}, follow_ups: [] };
  delete run.plan.set;
  delete run.plan.sets;
  run.status = "completed";
  run.items = [{ index: 0, name: "", steps: new Map([["g1", { outcome: "completed", result: { value: 7 } }]]) }];
  const records = [];
  deps.disk = { record: async (id, capture) => records.push(capture()) };
  const persistence = createRunPersistence(deps, () => 100, async () => {}, factory);
  return { run, deps, records, persistence };
}

function expectedRecord(run, extra = {}) {
  return {
    run_id: "snapshot", owner: "owner", goal: run.request.goal, answers: run.request.answers, projection: run.projection,
    plan_sha256: run.plan.plan_sha256, status: run.status, written_at: 100, ...extra,
  };
}

test("snapshots preserve full questions and optional fields while presentation trims question previews", async () => {
  const { run, deps, records, persistence } = await snapshotFixture();
  run.status = "needs_answer";
  const candidates = Array.from({ length: runsConfig.limits.candidate_preview_size + 2 }, (_, index) => ({ name: `Candidate ${index}` }));
  run.questions = [{ ref: "choice", answer_forms: {}, facts: { candidates }, lookup: { private: true } }];
  run.start_token = "start";
  run.stopped_at = 90;
  run.stop = { reason: "reason", detail: "detail", facts: { saved: true } };
  run.picks = [{ ref: "choice", token: "picked" }];
  run.on_failure = "skip";
  await persistence.persist(run);
  assert.deepEqual(records[0], expectedRecord(run, {
    start_token: "start", stopped_at: 90, stop: run.stop, questions: run.questions, result: { value: 7 }, picks: run.picks, on_failure: "skip",
  }));
  const shown = runView(run, deps, 100);
  assert.equal(JSON.stringify(shown).includes("private"), false);
  assert.equal(shown.candidates.choice.rows.length, runsConfig.limits.candidate_preview_size);
  assert.equal(records[0].questions[0].facts.candidates.length, candidates.length);
  assert.deepEqual(shown.result, records[0].result);
});

test("snapshot result selection preserves completed, confirmation, discarded, repeated, empty and file runs", async (t) => {
  const summary = { step: "g1", total: 2, read_for: 2, records_listed: 2 };
  const repeated = (run) => {
    run.plan.set = { ref: "selected", once: [] };
    run.items = [0, 1].map((index) => ({ index, name: `Item ${index}`, steps: new Map([["g1", { outcome: "completed", records: [{ id: index }] }]]) }));
  };
  const cases = [
    ["completed single read", () => {}, { value: 7 }],
    ["several goal steps keep no single result; the steps table lists them", (run) => {
      run.plan.steps.push({ ...run.plan.steps[0], key: "g2" }, { ...run.plan.steps[0], key: "g3" });
      run.items[0].steps.set("g2", { outcome: "completed", result: { value: 8 } });
      run.items[0].steps.set("g3", { outcome: "completed" });
    }, undefined],
    ["confirmation without a result", (run) => { run.status = "needs_confirmation"; run.items[0].steps.clear(); run.confirmation = { writes: [] }; }, undefined],
    ["discarded hides questions and results", (run) => { run.discarded = 1; run.questions = [{ ref: "hidden", answer_forms: {} }]; }, undefined],
    ["repeated read", repeated, summary],
    ["capped repeated read keeps paging text", (run) => { repeated(run); run.projection = { max_items: 1 }; }, {
      ...summary, records_listed: 1,
      rest: 'First 1 of 2 records, each under the record it was read for; the run holds all of them. For the rest, call operation_run with only {"run_id":"snapshot","read":{"step":"g1","offset":1}}. Do not conclude that a record is missing from the ones shown here.',
    }],
    ["a set of one record is summarized as a set of several is", (run) => {
      repeated(run); run.items.splice(1);
      run.items[0].steps.get("g1").result = { value: 9 };
    }, { ...summary, total: 1, read_for: 1, records_listed: 1 }],
    ["multiple sets prefer repeated summary", (run) => {
      repeated(run); run.plan.sets = [run.plan.set]; run.plan.steps[0].repeat = "selected";
      run.items[0].steps.get("g1").result = { value: 9 };
    }, { steps: [{ step: "g1", operation: "fabric/2", set: "selected", selected: 0, ...summary, read: { step: "g1" } }] }],
    ["empty completed read", (run) => { run.plan.set = { ref: "selected" }; run.items = []; }, { total: 0, read_for: 0, records_listed: 0 }],
    ["empty incomplete read", (run) => { run.plan.set = { ref: "selected" }; run.items = []; run.status = "paused"; }, undefined],
    ["file run omits repeated summary", (run) => { repeated(run); run.fileRun = { phase: "review", reviewed: [], approved: new Map(), totalBytes: 0, cursor: 0 }; }, undefined],
    ["file run keeps single result", (run) => { run.fileRun = { phase: "review", reviewed: [], approved: new Map(), totalBytes: 0, cursor: 0 }; }, { value: 7 }],
  ];
  for (const [name, configure, result] of cases) await t.test(name, async () => {
    const { run, deps, records, persistence } = await snapshotFixture();
    configure(run);
    await persistence.persist(run);
    assert.deepEqual(records[0], expectedRecord(run, result === undefined ? {} : { result }));
    assert.deepEqual(runView(run, deps, 100).result, result);
  });
});

test("snapshots update progress and capture current state only when disk invokes the callback", async () => {
  const { run, deps, records, persistence } = await snapshotFixture();
  run.plan.set = { ref: "selected" };
  let capture;
  const gate = Promise.withResolvers();
  deps.disk.record = async (id, snapshot) => { capture = snapshot; await gate.promise; };
  const events = [];
  run.recordRun = { progress: { update: () => {
    events.push("progress");
    run.items[0].steps.set("g1", { outcome: "completed", result: { captured: true } });
  } } };
  const pending = persistence.persist(run);
  assert.deepEqual(events, []);
  run.status = "paused";
  run.busy = true;
  const saved = capture();
  assert.deepEqual(events, ["progress"]);
  assert.deepEqual(saved, expectedRecord(run, { status: "running", result: { captured: true } }));
  gate.resolve();
  await pending;
  assert.equal(persistence.canUnload(run), false);
  assert.deepEqual(records, []);
});
