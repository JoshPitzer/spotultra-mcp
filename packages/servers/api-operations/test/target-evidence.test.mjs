import assert from "node:assert/strict";
import test from "node:test";
import { targetsOf, usedMembers } from "../dist/src/runs/target-evidence.js";
import { runView } from "../dist/src/runs/view.js";
import { RunReview } from "../dist/src/runs/review.js";
import { RunStateOwner } from "../dist/src/runs/state.js";
import { RunLifecycle } from "../dist/src/runs/lifecycle.js";

function fixture() {
  const records = [
    { id: "b", name: "Shared", kind: "Report", fallback: "West", tags: ["two", "one"] },
    { id: "a", name: "Shared", kind: "Model", region: "East", tags: ["one", "two"] },
    { id: "c", kind: "Notebook", fallback: "North" },
  ];
  const where = [{ member: "response:value[].region", coalesce: ["response:value[].region", "response:value[].fallback"], compare: "value", value: "West" }];
  const step = {
    key: "selected", source: { records: "response:value[]", identity: "response:value[].id", name: "response:value[].name", match_on: ["response:value[].kind"] },
    list: { show: ["response:value[].tags"], conditions: [] },
  };
  const selection = { records, identities: ["b", "a", "c"], names: ["Shared", "Shared", "Notebook"], read: { records, complete: true, first_page_only: false } };
  const matched = [{ ref: "children", records: ["z", "a"], lower_bound: 2 }];
  const run = {
    id: "target-fixture", owner: "owner", plan: { plan_sha256: "plan", steps: [step], inputs: [{ ref: "selected", binding: { kind: "set", step: "selected", where } }], set: { ref: "selected", once: [] } },
    selections: new Map([["selected", selection]]), matched: new WeakMap([[records[0], matched]]), origins: new WeakMap(), unlisted: new WeakMap(),
    items: [{ index: 0 }, { index: 1 }, { index: 2 }], withheld: [], kinFailures: new Map(),
  };
  const expected = [
    { name: "Shared", id: "b", coalesce: [{ fields: ["region", "fallback"], supplied_by: "fallback", value: "West" }], show: { tags: ["two", "one"], fallback: "West", kind: "Report" }, matched_in: [{ ref: "children", records: ["z", "a"], lower_bound: 2 }] },
    { name: "Shared", id: "a", coalesce: [{ fields: ["region", "fallback"], supplied_by: "region", value: "East" }], show: { tags: ["one", "two"], region: "East", kind: "Model" } },
    { name: "Notebook", id: "c", coalesce: [{ fields: ["region", "fallback"], supplied_by: "fallback", value: "North" }], show: { fallback: "North" }, no_name: true, named_by: "kind" },
  ];
  return { run, step, selection, records, matched, expected };
}

test("target evidence preserves record, property and array ordering, fallback names and matching proof", () => {
  const { run, step, selection, records, matched, expected } = fixture();
  const targets = targetsOf(run, step, selection);
  assert.deepEqual([...targets.keys()], records);
  assert.equal(JSON.stringify([...targets.values()]), JSON.stringify(expected));
  assert.notEqual(targets.get(records[0]).matched_in[0].records, matched[0].records);
  targets.get(records[0]).matched_in[0].records.reverse();
  assert.deepEqual(matched[0].records, ["z", "a"]);
});

test("target evidence keeps selection binding variants, leaves the members the selection stated out of show, and keeps absent inputs and duplicate record behavior", () => {
  const { run, step, selection, records } = fixture();
  for (const [binding, used] of [
    [{ kind: "select", match: { "response:value[].region": "East" } }, ["region"]],
    [{ kind: "each", elements: [{ match: { "response:value[].region": "East" } }, { match: { "response:value[].fallback": "West", "response:value[].region": "East" } }] }, ["region", "fallback"]],
    [undefined, []],
  ]) {
    step.serves = "input";
    run.plan.inputs = [{ ref: "input", binding }];
    step.source.match_on = [];
    step.list.show = [];
    const shown = [...targetsOf(run, step, selection).values()];
    assert.deepEqual(usedMembers(run, step).map((member) => member.split(".").at(-1)), used);
    assert.equal(shown[0].show, undefined);
    assert.equal(shown[1].show, undefined);
    assert.equal(shown[0].coalesce, undefined);
  }
  for (const args of [[undefined, selection], [step, undefined], [{}, selection]]) assert.equal(targetsOf(run, ...args).size, 0);
  selection.records = [records[0], records[0], null];
  selection.names = ["First", "Last"];
  selection.identities = ["first", "last"];
  const targets = targetsOf(run, step, selection);
  assert.deepEqual([...targets.keys()], [records[0], null]);
  assert.equal(targets.get(records[0]).name, "Last");
  assert.equal(targets.get(null).id, null);
  assert.equal(targets.get(null).name, "");
});

test("confirmation evidence and digests retain their pre-extraction values and invalidate changed target evidence", () => {
  const { run, records, matched } = fixture();
  let nonceCalls = 0;
  const review = new RunReview(new RunStateOwner(run).review(), new RunLifecycle(run), () => 1000, () => [], () => { nonceCalls += 1; return "nonce"; });
  const writes = [{ step: "write", item: 0, composed: { sha256: "request" } }];
  review.confirm(writes);
  assert.equal(run.confirmation.evidence, "133ed6755623321564718c116d02e26119e7803a6e9960757223404d5f87249f");
  assert.equal(run.confirmation.digest, "9507bcd4cac765e4c5b2eca389c0a950e500045bfdd54654fa2fe742dd944260");
  assert.equal(run.confirmation.skip_digest, "eff11418349a0948a20c397dc0df7de6e5f06053de1283dbd4e0412f7d3d3539");
  const original = { ...run.confirmation };
  run.previousApproval = original;
  review.confirm(writes);
  assert.deepEqual(run.confirmation, original);
  assert.equal(nonceCalls, 1);
  matched[0].records.reverse();
  review.confirm(writes);
  assert.notEqual(run.confirmation.evidence, original.evidence);
  assert.notEqual(run.confirmation.digest, original.digest);
  assert.equal(nonceCalls, 2);
  matched[0].records.reverse();
  records[0].fallback = "Changed";
  review.confirm(writes);
  assert.notEqual(run.confirmation.evidence, original.evidence);
});

test("rendered target pages preserve the same target representation and pagination", () => {
  const { run, expected } = fixture();
  run.recordRun = { targetItems: new Map([[0, run.items[0]], [1, run.items[1]], [2, run.items[2]]]) };
  const page = runView(run, undefined, 0, { targets: true, offset: 0, limit: 2 });
  assert.equal(JSON.stringify(page), JSON.stringify({ run_id: run.id, total: 3, offset: 0, targets: expected.slice(0, 2).map((target, index) => ({ ...target, request_item: index })), next_offset: 2 }));
  const last = runView(run, undefined, 0, { targets: true, offset: 2, limit: 2 });
  assert.equal(JSON.stringify(last), JSON.stringify({ run_id: run.id, total: 3, offset: 2, targets: [{ ...expected[2], request_item: 2 }] }));
});
