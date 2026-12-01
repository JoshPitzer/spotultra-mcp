import assert from "node:assert/strict";
import test from "node:test";
import { operationHandlers } from "../dist/src/server/operations.js";
import { OperationExecutorError } from "../../../server-core/dist/src/execution/errors.js";
import { run } from "../../../server-core/dist/src/execution/executor/outcome.js";

test("operation_compose exposes structured journal diagnostics and preserves no-send evidence", async () => {
  const runtime = {
    catalog: { entry: () => ({ provider: "onelake", reference_id: "60", contract_sha256: "fixture-sha" }) },
    invocation: async () => ({ tenant_id: "fixture-tenant", account_id: "fixture-account" }),
    executor: {
      compose: () => run({ input: { limits: { result_max_bytes: 8192, json_max_depth: 32 } } }, {}, async () => {
        throw new OperationExecutorError("write_journal_busy", {
          message: "The local write journal remained busy after waiting.", storage_operation: "lookup", sqlite_code: 5, retry_after_ms: 250,
        });
      }),
    },
  };
  const reply = await operationHandlers.operation_compose(runtime, { id: "onelake/60", operation_sha256: "fixture-sha", input: {} });
  assert.equal(reply.error.code, "write_journal_busy");
  assert.match(reply.error.message, /journal remained busy/);
  assert.equal(reply.storage_operation, "lookup");
  assert.equal(reply.sqlite_code, 5);
  assert.equal(reply.retry_after_ms, 250);
  assert.equal(reply.requests_attempted, 0);
  assert.equal(reply.successful_write_response, false);
});
