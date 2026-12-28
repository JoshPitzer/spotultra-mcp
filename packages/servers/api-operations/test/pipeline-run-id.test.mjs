import assert from "node:assert/strict";
import test from "node:test";
import { operationHandlers } from "../dist/src/server/operations.js";
import { corpusRuntime, json, signal } from "./support/corpus.mjs";
import { contractOf, guid } from "./support/generate.mjs";
import { rowsOf } from "./support/plan-groups.mjs";
import { settledRun } from "./support/runs.mjs";

const activities = "fabric/928";
const starts = ["fabric/206", "fabric/370"];
const runs = contractOf("fabric/205").path.split("}").at(-1);
const run = "path_parameters:jobInstanceId";
const pipeline = "path_parameters:dataPipelineId";
const stated = { "g1/path_parameters:workspaceId": { value: guid(1) }, "g1/body:lastUpdatedBefore": { value: "2030-01-01T00:00:00Z" } };

test("a stated run ID is sent as given, with no run list read and no pipeline asked for", async (t) => {
  const sent = [];
  const api = await corpusRuntime(t, async (url) => { sent.push(new URL(url).pathname); return json({ value: [], continuationToken: null }); });
  const reply = await settledRun(api, { goal: { operations: [activities] }, answers: { ...stated, [`g1/${run}`]: { value: guid(7) } } }, signal);
  assert.equal(reply.status, "completed", JSON.stringify(reply));
  assert.equal(sent.some((path) => path.includes(guid(7)) && path !== sent.at(-1) || path.endsWith(runs)), false, JSON.stringify(sent));
  assert.equal(sent.at(-1), contractOf(activities).path.replace("{workspaceId}", guid(1)).replace("{jobInstanceId}", guid(7)));
});

test("a run can still be chosen from the pipeline's own runs", async (t) => {
  const api = await corpusRuntime(t);
  const plan = await operationHandlers.operation_plan(api, { goal: { operations: [activities] }, answers: { ...stated, [`g1/${run}`]: { match: { jobType: "Pipeline" } } } });
  assert.ok(rowsOf(plan.questions).some((question) => question.ref.endsWith(pipeline)), JSON.stringify(plan.questions));
});

for (const start of starts) test(`the run that ${start} starts supplies the run ID`, async (t) => {
  const api = await corpusRuntime(t);
  const plan = await operationHandlers.operation_plan(api, { goal: { operations: [start, activities] }, answers: {} });
  assert.equal(rowsOf(plan.questions).some((question) => question.ref === `g2/${run}`), false, JSON.stringify(plan.questions));
});
