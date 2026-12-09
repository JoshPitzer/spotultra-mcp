import assert from "node:assert/strict";
import test from "node:test";
import { RunSelectionState } from "../dist/src/runs/state.js";
import { RunSelection } from "../dist/src/runs/execution-selection.js";

const source = {
  operation: "fabric/1", collection: "/v1/workspaces", scope: "caller", records: "response:value[]",
  identity: "response:value[].id", name: "response:value[].displayName", match_on: ["response:value[].displayName"], paging: { by: "none" },
};
const step = { key: "lookup", operation: source.operation, source };

function setup(sent = false) {
  const events = [];
  const run = { plan: { inputs: [], steps: [step] }, sent };
  const tokens = {
    register(value) { events.push(["register", value.value]); return "token-" + value.value; },
    save() { events.push(["save"]); },
  };
  const selection = new RunSelection({ corpus: { readers() { events.push(["readers"]); return []; } } }, run, new RunSelectionState(run), new AbortController().signal, {}, {}, {}, {}, tokens);
  return { selection, events };
}

function read(records, complete = true) {
  return { records, complete, first_page_only: false, pages: 1 };
}

test("choice restoration retains previous tokens in current candidate order and saves once", () => {
  const { selection, events } = setup();
  const records = [{ id: "b", displayName: "Beta" }, { id: "a", displayName: "Alpha" }];
  const previous = { facts: { candidates: [{ id: "a", token: "previous-a" }] } };
  const stopped = selection.matchQuestion(step, source, read(records), records, {}, undefined, undefined, previous);
  assert.equal(stopped.reason, "several_matches");
  assert.deepEqual(stopped.question.facts.candidates.map(({ id, token }) => [id, token]), [["b", "token-b"], ["a", "previous-a"]]);
  assert.deepEqual(events, [["register", "b"], ["save"]]);
});

test("an incomplete lookup stops before candidate tokens or additional reader discovery", () => {
  const { selection, events } = setup();
  const records = [{ id: "a", displayName: "Alpha" }];
  const stopped = selection.matchQuestion(step, source, read(records, false), records, {});
  assert.equal(stopped.reason, "list_incomplete");
  assert.equal(stopped.question, undefined);
  assert.deepEqual(stopped.facts, { list: "/v1/workspaces (fabric/1)", stop_reason: null, pages_read: 1, records_read: 1, resumable: false });
  assert.deepEqual(events, []);
});

for (const sent of [false, true]) {
  test(`an empty match discovers readers only before a send: sent=${sent}`, () => {
    const { selection, events } = setup(sent);
    const records = [{ id: "a", displayName: "Alpha" }, { displayName: "No identity" }];
    const stopped = selection.matchQuestion(step, source, read(records), [], { match: { "response:value[].displayName": "Missing" } });
    assert.equal(stopped.reason, "no_match");
    assert.deepEqual(stopped.question.facts.candidates.map(({ id }) => id), ["a"]);
    assert.deepEqual(events, [["register", "a"], ["save"], ...(sent ? [] : [["readers"]])]);
  });
}
