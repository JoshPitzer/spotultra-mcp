import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { errorFields, refusedServiceError } from "../dist/src/execution/service-error.js";

const settings = JSON.parse(await readFile(new URL("../config/execution/service-errors.json", import.meta.url), "utf8"));

test("a failed call reports Microsoft's error code and message from the body and nothing from the headers", () => {
  const fields = errorFields({ status: 404, headers: { authorization: "Bearer secret", "www-authenticate": "Bearer realm=secret" }, body: { error: { code: "WorkspaceNotFound", message: "The provided workspace was not found" }, requestId: "r-1" } }, 8);
  assert.deepEqual(fields, { error_code: "WorkspaceNotFound", error_message: "The provided workspace was not found" });
});

test("an overlong error message is cut to the configured size and marked", () => {
  const fields = errorFields({ status: 400, headers: {}, body: { error: { code: "Bad", message: "m".repeat(settings.message_max_bytes + 50) } } }, 8);
  assert.equal(Buffer.byteLength(fields.error_message), settings.message_max_bytes);
  assert.equal(fields.error_message_truncated, true);
  assert.equal(fields.error_code, "Bad");
});

test("an error response without a body reports no reason", () => {
  assert.deepEqual(errorFields({ status: 401, headers: {}, body: null }, 8), {});
});

test("a Fabric job instance that ended Failed reports the code and message of its failureReason", () => {
  const fields = errorFields({ status: 200, headers: {}, body: { id: "j-1", jobType: "RunNotebook", status: "Failed", failureReason: { requestId: "r-1", errorCode: "InvalidRequest", message: "Notebook content is empty" } } }, 8);
  assert.deepEqual(fields, { error_code: "InvalidRequest", error_message: "Notebook content is empty" });
});

test("a refused call keeps the actual HTTP status, the service's body, its code and the request ids the service sent, apart from each other", () => {
  const body = { requestId: "00000000-0000-0000-0000-000000000000", errorCode: "InvalidInput", moreDetails: [{ errorCode: "InvalidParameter", message: "The UseCallerIdentity field is required." }], message: "The request has an invalid input" };
  const text = JSON.stringify(body);
  const refused = refusedServiceError({ status: 400, headers: { "x-ms-request-id": "00000000-0000-0000-0000-000000000001", "x-ms-error-code": "InvalidInput", "content-type": "application/json" }, body, raw_text: text }, { json_max_depth: 8 });
  assert.deepEqual(refused, { http_status: 400, error_code: "InvalidInput", error_message: "The request has an invalid input", error_text: text, request_ids: { "x-ms-request-id": "00000000-0000-0000-0000-000000000001" } });
});

test("a refused call gives the request and activity ids under the configured header names, whatever their case", () => {
  const refused = refusedServiceError({ status: 500, headers: { RequestId: "00000000-0000-0000-0000-000000000002", ActivityId: "00000000-0000-0000-0000-000000000003" }, body: null }, { json_max_depth: 8 });
  assert.deepEqual(refused, { http_status: 500, request_ids: { requestid: "00000000-0000-0000-0000-000000000002", activityid: "00000000-0000-0000-0000-000000000003" } });
});

test("a refused call keeps the service's whole error text, however long", () => {
  const text = JSON.stringify({ errorCode: "InvalidInput", message: "x".repeat(300000) });
  const refused = refusedServiceError({ status: 400, headers: {}, body: JSON.parse(text), raw_text: text }, { json_max_depth: 8 });
  assert.equal(refused.error_text, text);
  assert.equal(refused.error_text_truncated, undefined);
});
