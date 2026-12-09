import assert from "node:assert/strict";
import test from "node:test";
import { operationHandlers } from "../dist/src/server/operations.js";

test("operation_compose exposes structured journal diagnostics and preserves no-send evidence", async () => {
  const code = "write_journal_busy";
  const message = "The local write journal remained busy after waiting.";
  const text = JSON.stringify({
    code, message, storage_operation: "lookup", sqlite_code: 5, retry_after_ms: 250,
    requests_attempted: 0, successful_write_response: false,
  });
  const metrics = { durationMs: 10, inputBytes: 0, outputBytes: Buffer.byteLength(text), statusCode: 0, count: 0, success: false, truncated: false };
  const entry = { provider: "onelake", reference_id: "60", contract_sha256: "fixture-sha" };
  const runtime = {
    catalog: { entry: () => entry },
    invocation: async () => ({ tenant_id: "fixture-tenant", account_id: "fixture-account" }),
    executor: { compose: async () => ({ code, outcome: "refused", text, metrics }) },
  };
  const reply = await operationHandlers.operation_compose(runtime, { id: "onelake/60", operation_sha256: entry.contract_sha256, input: {} });
  assert.deepEqual(reply.error, { code, message });
  assert.equal(reply.storage_operation, "lookup");
  assert.equal(reply.sqlite_code, 5);
  assert.equal(reply.retry_after_ms, 250);
  assert.equal(reply.requests_attempted, 0);
  assert.equal(reply.successful_write_response, false);
});
