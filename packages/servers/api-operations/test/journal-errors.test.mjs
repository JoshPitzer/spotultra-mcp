import assert from "node:assert/strict";
import test from "node:test";
import { operationHandlers } from "../dist/src/server/operations.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createOperationExecutor, digestHex, executorSettings } from "@spotultra/server-core";

test("operation_compose exposes structured journal diagnostics and preserves no-send evidence", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "api-journal-errors-"));
  const contract = JSON.stringify({
    document: "operation-contract", plane: "OneLake", spotultra_id: "60",
    operation: "CreateFixture", method: "PUT", path: "/fixture",
    host: "api.onelake.fabric.microsoft.com", execution_identity: "either",
    response: { variants: [{ status: 200, lifecycle: { kind: "terminal" } }] },
  });
  const entry = {
    id: "onelake/60", provider: "onelake", plane: "OneLake", reference_id: "60",
    effect: "write", contract_path: "fixture.json", contract_sha256: digestHex(contract),
  };
  let sends = 0;
  const executor = createOperationExecutor({
    ...executorSettings,
    catalog: { resolve: async () => entry, readText: async () => contract },
    credentials: { acquire: async () => "fixture-token" },
    downloads: { write: async () => assert.fail("Unexpected download") },
    fetch: async () => { sends++; assert.fail("Unexpected tenant request"); },
  }, root);
  let lock;
  t.after(async () => {
    lock?.close();
    await executor.close();
    await rm(root, { recursive: true, force: true });
  });
  const runtime = {
    catalog: { entry: () => entry },
    invocation: async () => ({ tenant_id: "fixture-tenant", account_id: "fixture-account" }),
    executor,
  };
  const request = { id: entry.id, operation_sha256: entry.contract_sha256, input: {} };
  const ready = await operationHandlers.operation_compose(runtime, request);
  assert.equal(ready.error, undefined);
  assert.equal(typeof ready.digest, "string");
  lock = new DatabaseSync(join(root, ".write-outcomes", "attempts.sqlite"));
  lock.exec("BEGIN EXCLUSIVE");
  const reply = await operationHandlers.operation_compose(runtime, request);
  assert.equal(reply.error.code, "write_journal_busy");
  assert.match(reply.error.message, /journal remained busy/);
  assert.equal(reply.storage_operation, "lookup");
  assert.equal(reply.sqlite_code, 5);
  assert.equal(reply.retry_after_ms, 250);
  assert.equal(reply.requests_attempted, 0);
  assert.equal(reply.successful_write_response, false);
  assert.equal(sends, 0);
});
