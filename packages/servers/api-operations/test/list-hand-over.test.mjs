import assert from "node:assert/strict";
import test from "node:test";
import { buildPlan, parsePlanRequest } from "../dist/src/planning/index.js";
import { createRunner, createRunStore } from "../dist/src/runs/index.js";
import { completed, context, fakeInvoker, listHandlers, planningCorpus } from "./fixtures/chains.mjs";
import { settledRunner } from "./support/runs.mjs";

const signal = new AbortController().signal;
const corpus = planningCorpus();
const created = { tags: [{ id: "tag-a", displayName: "Alpha" }, { id: "tag-b", displayName: "Beta" }] };
const applyAnswers = {
  "g1/body:createTagsRequest": { value: [{ displayName: "Alpha" }, { displayName: "Beta" }] },
  "g2/path_parameters:workspaceId": { match: { displayName: "ABC" } },
  "g2/path_parameters:itemId": { match: { displayName: "Sales" } },
};

const plan = (operations, answers) => buildPlan(corpus, parsePlanRequest({ goal: { operations }, answers }));
const input = (result, ref) => result.inputs.find((entry) => entry.ref === ref);

test("a list an earlier goal returns is handed over to an input that takes many", async () => {
  const result = await plan(["fabric/95", "fabric/96"], applyAnswers);
  assert.equal(result.runnable, true, JSON.stringify(result.questions));
  assert.deepEqual(input(result, "g2/body:tags").binding, { kind: "hand_over", step: "g1", returns: "response:tags[].id" });
  assert.deepEqual(result.proposed.map((entry) => entry.ref), ["g2/body:tags"]);
});

test("a list return is never handed over to an input that takes one value", async () => {
  const result = await plan(["fabric/95", "fabric/97"], { "g1/body:createTagsRequest": { value: [{ displayName: "Alpha" }] } });
  assert.notEqual(input(result, "g2/path_parameters:tagId").binding?.kind, "hand_over");
  assert.ok(result.questions.some((question) => question.ref === "g2/path_parameters:tagId"));
});

test("a run sends every id the producer returned as the list input of the later write", async (t) => {
  const handlers = {
    "fabric/1": () => completed({ value: [{ id: "ws", displayName: "ABC" }] }),
    "fabric/2": () => completed({ value: [{ id: "item", displayName: "Sales", type: "Report" }] }),
    "fabric/95": () => completed(created),
    "fabric/96": () => completed(null),
  };
  const invoker = fakeInvoker(listHandlers(handlers));
  const runner = settledRunner(createRunner({ corpus, invoker, store: createRunStore() }));
  t.after(() => runner.close());
  const goal = { operations: ["fabric/95", "fabric/96"] };
  const made = await plan(goal.operations, applyAnswers);
  let result = await runner.handle({ goal, answers: applyAnswers, plan_sha256: made.plan_sha256 }, context, signal);
  for (let turn = 0; result.status === "needs_confirmation" && turn < 5; turn += 1) result = await runner.handle({ run_id: result.run_id, confirm: result.confirmation.digest }, context, signal);
  assert.equal(result.status, "completed", JSON.stringify(result.stop));
  const applied = invoker.sent.filter((call) => call.id === "fabric/96");
  assert.equal(applied.length, 1);
  assert.deepEqual(applied[0].values["body:tags"], ["tag-a", "tag-b"]);
});
