import assert from "node:assert/strict";
import test from "node:test";
import { buildPlan, parsePlanRequest } from "../dist/src/planning/index.js";
import { planningCorpus } from "./fixtures/chains.mjs";
import { inputOf as input } from "./support/plan-groups.mjs";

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
