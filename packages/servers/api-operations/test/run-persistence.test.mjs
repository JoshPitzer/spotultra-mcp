import assert from "node:assert/strict";
import test from "node:test";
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
