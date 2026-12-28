import assert from "node:assert/strict";
import test from "node:test";
import { operationHandlers } from "../dist/src/server/operations.js";
import { corpusRuntime, json, signal } from "./support/corpus.mjs";
import { contractOf, guid, liveOperations } from "./support/generate.mjs";
import { settledRun } from "./support/runs.mjs";

const accept = "Accept";
const declares = (id) => contractOf(id).header_parameters?.members.some((member) => member.name === accept) === true;
const id = liveOperations.find((entry) => declares(entry) && contractOf(entry).response.variants.some((variant) => variant.lifecycle.kind === "fabric_core_lro" && variant.lifecycle.result_status !== undefined));
const [workspace, dataflow, operation] = [guid(1), guid(2), guid(3)];
const input = { "path:workspaceId": workspace, "path:dataflowId": dataflow, "body:queryName": "Rows" };

function service(started) {
  const sent = [];
  return { sent, fetch: async (url, init) => {
    const path = new URL(url).pathname;
    if (init.method === "GET" && /\/(?:workspaces|dataflows|items)$/u.test(path)) return json({ value: [{ id: path.endsWith("workspaces") ? workspace : dataflow, displayName: "Rows", type: path.endsWith("workspaces") ? "Workspace" : "Dataflow", workspaceId: workspace }] });
    const kind = init.method === "POST" ? "start" : path.endsWith("/result") ? "result" : "status";
    sent.push([kind, new Headers(init.headers).get(accept)]);
    if (kind === "start" && started) return new Response(null, { status: 202, headers: { "x-ms-operation-id": operation, "retry-after": "0" } });
    if (kind === "status") return json({ status: "Succeeded", createdTimeUtc: "2027-01-01T00:00:00", lastUpdatedTimeUtc: "2027-01-01T00:00:01", percentComplete: 100 });
    return new Response(Buffer.from([1, 2, 3]), { status: 200, headers: { "content-type": "application/vnd.apache.arrow.stream" } });
  } };
}

const expected = (first, started) => started ? [["start", first], ["status", "application/json"], ["result", first]] : [["start", first]];
const quick = { sleep: async () => {}, wait: async () => {} };

test("an operation that declares Accept is called without the JSON default, and its result is read the way it was first asked for", async (t) => {
  for (const started of [false, true]) {
    for (const given of [undefined, "application/x-rows"]) {
      const { sent, fetch } = service(started);
      const api = await corpusRuntime(t, fetch, quick);
      const reply = await operationHandlers.operation_call(api, { id, input: { ...input, ...(given === undefined ? {} : { [`header:${accept}`]: given }) } }, signal);
      assert.equal(reply.outcome, "completed", JSON.stringify(reply));
      assert.deepEqual(sent, expected(given ?? null, started));
    }
  }
});

test("a run sends an operation that declares Accept the same way, and reads its result the same way", async (t) => {
  for (const started of [false, true]) {
    const { sent, fetch } = service(started);
    const api = await corpusRuntime(t, fetch, quick);
    const answers = { "g1/path_parameters:workspaceId": { value: workspace }, "g1/path_parameters:dataflowId": { value: dataflow }, "g1/body:queryName": { value: "Rows" } };
    let run = await settledRun(api, { goal: { operations: [id] }, answers }, signal);
    if (run.confirmation !== undefined) run = await settledRun(api, { run_id: run.run_id, confirm: run.confirmation.digest }, signal);
    assert.equal(run.status, "completed", JSON.stringify(run));
    assert.deepEqual(sent, expected(null, started));
  }
});

test("an operation that does not declare Accept asks for JSON", async (t) => {
  const { sent, fetch } = service(false);
  const api = await corpusRuntime(t, fetch, quick);
  const other = liveOperations.find((entry) => contractOf(entry).path === "/v1/workspaces/{workspaceId}" && contractOf(entry).method === "GET");
  await operationHandlers.operation_call(api, { id: other, input: { "path:workspaceId": workspace } }, signal);
  assert.deepEqual(sent, [["status", "application/json"]]);
});
