import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { errorFields } from "../dist/src/execution/service-error.js";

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
