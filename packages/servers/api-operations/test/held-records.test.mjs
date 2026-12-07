import assert from "node:assert/strict";
import test from "node:test";
import { buildPlan, parsePlanRequest } from "../dist/src/planning/index.js";
import { createRunner, createRunStore } from "../dist/src/runs/index.js";
import { completed, context, fakeInvoker, listHandlers, planningCorpus } from "./fixtures/chains.mjs";
import { inputOf as input } from "./support/plan-groups.mjs";
import { confirmedRun, settledRunner } from "./support/runs.mjs";

const signal = new AbortController().signal;
const corpus = planningCorpus();
const goal = { operations: ["fabric/98", "fabric/99"] };
const answers = {
  "g1/path_parameters:workspaceId": { set: "all" },
  "g1/list": { set: { where: { displayName: { contains: "Silver" } } } },
  "g2/path_parameters:workspaceId": { same_as: "g1/path_parameters:workspaceId" },
  "g2/body:label": { value: "Reviewed" },
};
const plan = (given) => buildPlan(corpus, parsePlanRequest({ goal, answers: given }));
const step = (result, key) => result.steps.find((entry) => entry.key === key);

test("an input whose records an earlier goal read already selected is filled from that read, not read again", async () => {
  const result = await plan(answers);
  assert.equal(result.runnable, true, JSON.stringify(result.questions));
  assert.deepEqual(input(result, "g2/path_parameters:itemId").binding, { kind: "set", step: "g2/path_parameters:itemId", where: [] });
  const selection = step(result, "g2/path_parameters:itemId");
  assert.equal(selection.operation, "fabric/98");
  assert.equal(selection.held, "g1");
  assert.ok(selection.after.includes("g1"));
  assert.ok(!result.steps.some((entry) => entry.operation === "fabric/2"));
  assert.deepEqual(result.proposed.map((entry) => [entry.ref, entry.step]), [["g2/path_parameters:itemId", "g1"]]);
});

test("an answer for the input replaces the records the earlier read holds", async () => {
  const result = await plan({ ...answers, "g2/path_parameters:itemId": { set: { where: { displayName: { contains: "Silver" } } } } });
  assert.equal(step(result, "g2/path_parameters:itemId").operation, "fabric/2");
  assert.equal(step(result, "g2/path_parameters:itemId").held, undefined);
  assert.deepEqual(result.proposed, []);
});

test("records are not taken from an earlier read of other workspaces", async () => {
  const result = await plan({ ...answers, "g2/path_parameters:workspaceId": { match: { displayName: "ABC" } } });
  assert.ok(!result.steps.some((entry) => entry.held !== undefined));
  assert.ok(result.questions.some((question) => question.ref === "g2/path_parameters:itemId"));
});

test("records are not taken from an earlier read whose operation has more than one list, since the run keeps no records for it", async () => {
  const base = planningCorpus();
  const twoLists = {
    ...base,
    valueSource: (id) => {
      const entry = base.valueSource(id);
      if (id !== "fabric/98") return entry;
      const [first] = entry.document.lists;
      return { ...entry, document: { ...entry.document, lists: [first, { ...first, records: "response:other[]" }] } };
    },
  };
  const { "g1/list": _conditions, ...unfiltered } = answers;
  const result = await buildPlan(twoLists, parsePlanRequest({ goal, answers: unfiltered }));
  assert.ok(!result.steps.some((entry) => entry.held !== undefined));
  assert.ok(result.questions.some((question) => question.ref === "g2/path_parameters:itemId"));
});

test("a run writes to exactly the records the earlier read selected, in each workspace, without a second list read", async (t) => {
  const lakehouses = { west: [{ id: "w-silver", displayName: "West_Silver" }, { id: "w-bronze", displayName: "West_Bronze" }], east: [{ id: "e-silver", displayName: "East_Silver" }] };
  const handlers = {
    "fabric/1": () => completed({ value: [{ id: "west", displayName: "West" }, { id: "east", displayName: "East" }] }),
    "fabric/98": (values) => completed({ value: lakehouses[values["path:workspaceId"]] }),
    "fabric/2": () => { throw new Error("the item list must not be read"); },
    "fabric/99": () => completed(null),
  };
  const invoker = fakeInvoker(listHandlers(handlers));
  const runner = settledRunner(createRunner({ corpus, invoker, store: createRunStore() }));
  t.after(() => runner.close());
  const made = await plan(answers);
  const result = await confirmedRun(runner, { goal, answers, plan_sha256: made.plan_sha256 }, context, signal);
  assert.equal(result.status, "completed", JSON.stringify(result.stop));
  assert.equal(invoker.sent.filter((call) => call.id === "fabric/98").length, 2);
  assert.deepEqual(invoker.sent.filter((call) => call.id === "fabric/99").map((call) => [call.values["path:workspaceId"], call.values["path:itemId"]]), [["west", "w-silver"], ["east", "e-silver"]]);
});
