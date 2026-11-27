import assert from "node:assert/strict";
import test from "node:test";
import { operationHandlers } from "../dist/src/server/operations.js";
import { corpusRuntime, json, signal } from "./support/corpus.mjs";

const id = "fabric/91";
const input = { "path:operationId": "00000000-0000-0000-0000-000000000000" };
const succeeded = { status: "Succeeded", createdTimeUtc: "2026-11-27T02:07:49.9509499", lastUpdatedTimeUtc: "2026-11-27T02:07:50.2881322", percentComplete: 100, error: null, blobInfoId: null, resultContentType: null };
const failed = [
  { status: "Failed", createdTimeUtc: "2026-11-27T02:07:15.3970928", lastUpdatedTimeUtc: "2026-11-27T02:07:15.8369328", percentComplete: null, error: { errorCode: "UnknownError", message: "Report Workload failed to import the report with report id 00000000-0000-0000-0000-000000000000. Content provider provided invalid package content stream", isRetriable: false }, blobInfoId: null, resultContentType: null },
  { status: "Failed", createdTimeUtc: "2026-11-27T02:05:57.6215449", lastUpdatedTimeUtc: "2026-11-27T02:05:57.7720597", percentComplete: null, error: { errorCode: "Workload_FailedToParseFile", message: "Report Workload failed to import the report with report id 00000000-0000-0000-0000-000000000000. Cannot read 'definition.pbir'. 'definition.pbir':\r\nInvalid type. Expected Integer, Null but got String. Path 'datasetReference.byConnection.pbiServiceModelId', line 1, position 271.\r\n", isRetriable: false }, blobInfoId: null, resultContentType: null },
];

async function read(t, body) {
  const api = await corpusRuntime(t, async () => json(body, 200));
  return operationHandlers.operation_send(api, { id, operation_sha256: api.catalog.entry(id).contract_sha256, input }, signal);
}

test("an operation state that succeeded with error null is read and projects as Succeeded", async (t) => {
  const result = await read(t, succeeded);
  assert.equal(result.code, undefined, JSON.stringify(result));
  assert.equal(result.http_status, 200);
  assert.equal(result.response.projection_outcome, "projected");
  assert.equal(result.response.data.status, "Succeeded");
  assert.equal(result.response.data.percentComplete, 100);
});

test("an operation state that failed still projects with its error code", async (t) => {
  for (const body of failed) {
    const result = await read(t, body);
    assert.equal(result.code, undefined, JSON.stringify(result));
    assert.equal(result.response.data.status, "Failed");
    assert.equal(result.response.data.error.errorCode, body.error.errorCode);
  }
});

test("an operation state whose error is neither an object nor null is refused", async (t) => {
  const result = await read(t, { ...succeeded, status: "Failed", error: 42 });
  assert.equal(result.code, "response_contract_violation");
  assert.equal(result.response, undefined);
});
