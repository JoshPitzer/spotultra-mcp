import assert from "node:assert/strict";
import test from "node:test";
import { RunSelectionTraversal } from "../dist/src/runs/selection-traversal.js";
import { RunSelectionState } from "../dist/src/runs/state.js";
import { Cancelled, RunStop } from "../dist/src/runs/run-errors.js";
import { runsConfig } from "../dist/src/runs/config.js";

const source = {
  operation: "parents", collection: "/parents", records: "response:value[]", identity: "response:value[].id",
  name: "response:value[].name", scope: "caller", paging: { by: "none" },
};
const childSource = { ...source, operation: "children", collection: "/children" };
const parents = ["a", "b", "c"].map((id) => ({ id, name: id, target: id }));
const read = (records) => ({ records, complete: true, first_page_only: false, pages: 1 });
const selection = (records) => ({ records, identities: records.map(({ id }) => id), names: records.map(({ name }) => name), read: read(records) });
const childStep = { key: "children", name: "Children", operation: "children", source: childSource, list: { records: childSource.records, paging: { by: "none" }, show: ["response:value[].id"] } };
const targetStep = { key: "target", operation: "target", source: { ...childSource, operation: "target" } };

function fixture(interrupt) {
  const run = {
    plan: { inputs: [], set: { ref: "parents" }, steps: [{ key: "parents", source }, childStep, targetStep, { key: "write", role: "goal", effect: "write" }] },
    selections: new Map([["parents", selection(parents)]]), origins: new WeakMap(),
    matched: new Map(), childReads: new Map(), notes: [], unreadable: [],
  };
  const events = [];
  let count = 0;
  const controller = new AbortController();
  const fetched = (record) => {
    events.push(record.id);
    const result = read([{ id: "child-" + record.id, name: record.name }]);
    if (++count === 1 && interrupt) controller.abort(interrupt === "cancel" ? new Cancelled() : undefined);
    return result;
  };
  const actions = {
    waited: () => [], unmatchedValues: () => {}, unreadable: () => {},
    matching: async (step, source, read) => ({ records: read.records, where: [], undecided: [] }),
    selection: (step, source, read, found) => ({ ...selection(found.records), read }),
  };
  const make = (signal) => new RunSelectionTraversal({ corpus: { operation: () => ({ path: "/children" }) } }, run, new RunSelectionState(run), signal, {}, {
    readList: async (operation, records, paging, values) => fetched(values.record),
  }, {
    read: async (step, source, context) => fetched(context.outer.record),
    readEntries: async (step, source, entries) => fetched(entries[0].value),
    recordValues: async (step, source, record) => ({ entries: [{ member: "record", value: record }], values: { record } }),
    narrowing: async () => new Map(),
  }, actions);
  return { run, events, controller, make };
}

const condition = { ref: "has-child", member: "response:value[].id", compare: "child_list", child: { step: "children", records: childSource.records, where: [] } };
const targetCondition = { ref: "target-is", member: "response:value[].target", resource_step: "target" };

for (const kind of ["nested", "child", "record target"]) {
  const perform = async (fixture, handler) => {
    if (kind === "nested") {
      await handler.nestedSelection("children", "parents");
      return fixture.run.selections.get("children");
    }
    if (kind === "child") return handler.childMatches(source, parents, condition, "child-key");
    return handler.perRecordTargets(source, parents, targetCondition, "target-key");
  };
  for (const interrupt of ["pause", "cancel"]) {
    test(`${kind} traversal preserves completed reads and evidence across ${interrupt} and resume`, async () => {
      const uninterrupted = fixture();
      const expected = await perform(uninterrupted, uninterrupted.make(uninterrupted.controller.signal));
      const resumed = fixture(interrupt);
      await assert.rejects(perform(resumed, resumed.make(resumed.controller.signal)), (error) => {
        assert.ok(error instanceof RunStop);
        assert.equal(error.reason, interrupt === "cancel" ? runsConfig.limits.cancelled_reason : runsConfig.limits.paused_reason);
        return true;
      });
      assert.deepEqual(resumed.events, ["a"]);
      const checkpoint = kind === "nested" ? resumed.run.nestedSelection : kind === "child" ? resumed.run.childMatches.get("child-key") : resumed.run.recordConditions.get("target-key");
      assert.equal(checkpoint.cursor, 1);
      const actual = await perform(resumed, resumed.make(new AbortController().signal));
      assert.deepEqual(actual, expected);
      assert.deepEqual(resumed.events, uninterrupted.events);
      assert.deepEqual(resumed.run.matched, uninterrupted.run.matched);
      assert.deepEqual(resumed.run.childReads, uninterrupted.run.childReads);
      if (kind === "nested") assert.equal(resumed.run.nestedSelection, undefined);
      if (kind === "child") {
        assert.equal(checkpoint.reported, true);
        await perform(resumed, resumed.make(new AbortController().signal));
        assert.deepEqual(resumed.events, uninterrupted.events);
        assert.deepEqual(resumed.run.childReads, uninterrupted.run.childReads);
      }
    });
  }
  test(`${kind} traversal checks cancellation before the first lookup`, async () => {
    const cancelled = fixture();
    cancelled.controller.abort(new Cancelled());
    await assert.rejects(perform(cancelled, cancelled.make(cancelled.controller.signal)), { reason: runsConfig.limits.cancelled_reason });
    assert.deepEqual(cancelled.events, []);
  });
}
