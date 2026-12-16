import { diagnostics } from "./support/diagnostics.mjs";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { digestHex, executorSettings } from "../dist/src/index.js";
import { createOperationExecutor } from "../dist/src/assembly/executor.js";
import journal from "../dist/config/storage/uncertain-writes.json" with { type: "json" };

test("send reports a busy journal lookup without sending the write", async (t) => {
  t.mock.property(journal, "busy_timeout_ms", 10);
  const root = await mkdtemp(join(tmpdir(), "executor-journal-"));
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
  const fetch = t.mock.fn(async () => new Response(null, { status: 200 }));
  let executor;
  let lock;
  try {
    executor = createOperationExecutor({
      ...executorSettings,
      diagnostics,
      catalog: { resolve: async () => entry, readText: async () => contract },
      credentials: { acquire: async () => "fixture-token" },
      downloads: { write: async () => assert.fail("Unexpected download") },
      fetch,
    }, root);
    const request = { plane: entry.provider, id: entry.reference_id, operation_sha256: entry.contract_sha256, values: {} };
    const context = { tenant_id: "fixture-tenant", account_id: "fixture-account" };
    const ready = await executor.send(request, context);
    assert.equal(ready.outcome, "succeeded", ready.text);
    assert.equal(fetch.mock.callCount(), 1);

    lock = new DatabaseSync(join(root, journal.directory, journal.file));
    lock.exec("BEGIN EXCLUSIVE");
    const reply = await executor.send(request, context);
    assert.equal(reply.outcome, "refused");
    assert.equal(reply.code, "write_journal_busy");
    const details = JSON.parse(reply.text);
    assert.equal(details.code, reply.code);
    assert.equal(details.message, journal.messages.busy);
    assert.equal(details.storage_operation, "lookup");
    assert.equal(details.sqlite_code, 5);
    assert.equal(details.retry_after_ms, journal.retry_after_ms);
    assert.equal(details.requests_attempted, 0);
    assert.equal(details.successful_write_response, false);
    assert.equal(fetch.mock.callCount(), 1);
  } finally {
    lock?.close();
    await executor?.close();
    await rm(root, { recursive: true, force: true });
  }
});
