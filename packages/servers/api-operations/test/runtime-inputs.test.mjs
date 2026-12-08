import assert from "node:assert/strict";
import test from "node:test";
import { buildPlan, parsePlanRequest } from "../dist/src/planning/index.js";
import { createRunner, createRunStore } from "../dist/src/runs/index.js";
import { completed, context, fakeInvoker, listHandlers, planningCorpus } from "./fixtures/chains.mjs";
import { inputOf as input } from "./support/plan-groups.mjs";
import { confirmedRun, settledRunner } from "./support/runs.mjs";

const signal = new AbortController().signal;

const corpus = planningCorpus();
const plan = (operations, answers) => buildPlan(corpus, parsePlanRequest({ goal: { operations }, ...(answers === undefined ? {} : { answers }) }));

test("a runtime input whose value the client chooses is asked of the person, not blocked", async () => {
  const result = await plan(["onelake/90"]);
  assert.equal(result.runnable, false);
  assert.deepEqual(result.blocked, []);
  const question = result.questions.find((entry) => entry.ref === "g1/query_parameters:position");
  assert.equal(question.answer_forms.value, true);
  assert.equal(input(result, "g1/query_parameters:position").state, "unresolved");
  assert.equal(input(result, "g1/query_parameters:blockid").state, "left_out");
});

test("a value the person states for a client-chosen runtime input is sent as stated", async () => {
  const result = await plan(["onelake/90"], { "g1/query_parameters:position": { value: 128 }, "g1/query_parameters:blockid": { value: "YmxvY2stMDAx" } });
  assert.equal(result.runnable, true, JSON.stringify(result.questions));
  assert.deepEqual(input(result, "g1/query_parameters:position").binding, { kind: "value", value: 128 });
  assert.deepEqual(input(result, "g1/query_parameters:blockid").binding, { kind: "value", value: "YmxvY2stMDAx" });
});

test("a required runtime input whose handler neither runs nor is client-chosen is still blocked", async () => {
  const result = await plan(["onelake/91"]);
  assert.deepEqual(result.blocked.map((entry) => entry.ref), ["g1/header_parameters:x-ms-lease-id"]);
});

test("a value an earlier step returns in a plain response header is handed over as it is", async (t) => {
  const invoker = fakeInvoker(listHandlers({
    "onelake/92": () => completed(null, { headers: { "x-ms-copy-id": "copy-123" } }),
    "onelake/93": () => completed(null),
  }));
  const runner = settledRunner(createRunner({ corpus, invoker, store: createRunStore() }));
  t.after(() => runner.close());
  const goal = { operations: ["onelake/92", "onelake/93"] };
  const answers = { "g1/body:source": { value: "https://example.invalid/source" } };
  const made = await plan(goal.operations, answers);
  assert.deepEqual(input(made, "g2/query_parameters:copyid").binding, { kind: "hand_over", step: "g1", returns: "header:x-ms-copy-id" });
  const result = await confirmedRun(runner, { goal, answers, plan_sha256: made.plan_sha256 }, context, signal);
  assert.equal(result.status, "completed", JSON.stringify(result.stop));
  assert.deepEqual(invoker.sent.filter((call) => call.id === "onelake/93").map((call) => call.values["query:copyid"]), ["copy-123"]);
});

for (const head of ["head-1", null]) {
  test(`a value beside the records of an earlier list read is handed over, and an optional one that is ${head === null ? "empty is left out" : "present is sent"}`, async (t) => {
    const status = { workspaceHead: head, remoteCommitHash: "remote-9", changes: [{ itemMetadata: { displayName: "Sales" } }] };
    const invoker = fakeInvoker(listHandlers({
      "fabric/1": () => completed({ value: [{ id: "ws", displayName: "ABC" }] }),
      "fabric/316": () => completed(status),
      "fabric/317": () => completed(null),
    }));
    const runner = settledRunner(createRunner({ corpus, invoker, store: createRunStore() }));
    t.after(() => runner.close());
    const goal = { operations: ["fabric/316", "fabric/317"] };
    const answers = { "g1/path_parameters:workspaceId": { match: { displayName: "ABC" } }, "g2/path_parameters:workspaceId": { same_as: "g1/path_parameters:workspaceId" } };
    const made = await plan(goal.operations, answers);
    assert.equal(made.runnable, true, JSON.stringify(made.questions));
    const result = await confirmedRun(runner, { goal, answers, plan_sha256: made.plan_sha256 }, context, signal);
    assert.equal(result.status, "completed", JSON.stringify(result.stop));
    const sent = invoker.sent.find((call) => call.id === "fabric/317").values;
    assert.equal(sent["body:remoteCommitHash"], "remote-9");
    assert.equal(sent["body:workspaceHead"], head === null ? undefined : head);
  });
}
