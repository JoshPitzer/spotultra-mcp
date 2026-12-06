import assert from "node:assert/strict";
import test from "node:test";
import { operationHandlers } from "../dist/src/server/operations.js";
import { corpusRuntime, json, signal } from "./support/corpus.mjs";
import { settledRun } from "./support/runs.mjs";

const goal = { operations: ["fabric/223"] };
const parameters = [{ name: "Region", type: "String", isRequired: false, defaultValue: "north" }, { name: "Amount", type: "Number", isRequired: false, defaultValue: 10 }];

for (const [name, value] of [["Region", "west"], ["Amount", 25]]) {
  test(`a dataflow run overrides parameter ${name} with the plain value ${JSON.stringify(value)}, as Fabric takes it`, async (t) => {
    const api = await corpusRuntime(t, async (address) => {
      const path = new URL(address).pathname;
      if (path.endsWith("/v1/workspaces")) return json({ value: [{ id: "11111111-1111-4111-8111-111111111111", displayName: "Sales" }] });
      if (path.endsWith("/dataflows")) return json({ value: [{ id: "22222222-2222-4222-8222-222222222222", displayName: "Flow", type: "Dataflow" }] });
      if (path.endsWith("/parameters")) return json({ value: parameters });
      return json({ error: { code: "NotStubbed" } }, 404);
    });
    const answers = {
      "g1/path_parameters:workspaceId": { match: { displayName: "Sales" } },
      "g1/path_parameters:dataflowId": { match: { displayName: "Flow" } },
      "g1/body:executionData.parameters[].parameterName": { each: [{ match: { name } }] },
      "g1/body:executionData.parameters[].type": { value: "Automatic" },
      "g1/body:executionData.parameters[].value": { value },
    };
    const plan = await operationHandlers.operation_plan(api, { goal, answers });
    assert.equal(plan.runnable, true, JSON.stringify([plan.questions, plan.blocked]).slice(0, 400));
    const run = await settledRun(api, { plan_sha256: plan.plan_sha256, goal, answers }, signal);
    assert.equal(run.status, "needs_confirmation", JSON.stringify(run.stop));
    assert.deepEqual(run.confirmation.writes[0].shown[0].body, { executionData: { parameters: [{ parameterName: name, type: "Automatic", value }] } });
  });
}
