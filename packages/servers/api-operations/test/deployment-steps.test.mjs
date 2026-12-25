import assert from "node:assert/strict";
import test from "node:test";
import { operationHandlers } from "../dist/src/server/operations.js";
import { corpusRuntime, signal } from "./support/corpus.mjs";
import { json } from "./support/fixtures.mjs";
import { guid } from "./support/generate.mjs";

const item = { index: 0, description: "Deploy", status: "Succeeded", sourceAndTarget: { sourceItemId: guid(5), itemType: "Notebook" } };
const time = "2026-12-25T04:07:15Z";
const deployment = (steps) => ({ id: guid(3), type: "Deploy", status: "Succeeded", lastUpdatedTime: time, executionPlan: { steps } });
const inputs = { "fabric/32": { "path:deploymentPipelineId": guid(1), "body:sourceStageId": guid(2), "body:targetStageId": guid(4) }, "fabric/34": { "path:deploymentPipelineId": guid(1), "path:operationId": guid(3) } };

for (const [id, input] of Object.entries(inputs)) test(`a finished deployment is an answer when a step has no source item (${id})`, async (t) => {
  const job = { index: 1, description: "Run", status: "Succeeded" };
  for (const step of [{ ...job, sourceAndTarget: { itemType: "FabricJob" } }, job]) {
    const runtime = await corpusRuntime(t, async () => json(deployment([item, step])));
    const reply = await operationHandlers.operation_call(runtime, { id, input }, signal);
    assert.equal(reply.error, undefined, JSON.stringify(reply));
    assert.equal(reply.http_status, 200);
    assert.ok(JSON.stringify(reply).includes(guid(5)));
  }
});
