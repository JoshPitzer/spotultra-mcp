import assert from "node:assert/strict";
import test from "node:test";
import { OperationExecutorError } from "../dist/src/execution/errors.js";
import { run } from "../dist/src/execution/executor/outcome.js";
import { dispatchWrite } from "../dist/src/execution/write-guard.js";
import { createUncertainWrites } from "../dist/src/storage/uncertain-writes.js";
import { writeKey } from "../dist/src/execution/uncertain.js";

const context = { tenant_id: "fixture-tenant", account_id: "fixture-account" };
const ticket = {
  operation: { entry: { effect: "write", id: "fixture/1" }, contract: { responseVariants: [] } },
  request: { display: { method: "PUT", url: "https://example.invalid/fixture" } },
};
const limits = { result_max_bytes: 8192, json_max_depth: 32 };
const busy = () => new OperationExecutorError("write_journal_busy", { message: "The local write journal remained busy after waiting.", storage_operation: "settle", sqlite_code: 5 });

for (const status of [200, 202, 503, undefined]) {
  test(`settlement failure preserves the outcome after ${status ?? "an interrupted send"} and prevents a second send`, async () => {
    const journal = createUncertainWrites();
    const key = writeKey(ticket.operation.entry.id, ticket.request.display);
    let token;
    let sends = 0;
    const parts = {
      input: { limits },
      uncertain: {
        get: (...args) => journal.get(...args),
        begin: (...args) => { token = journal.begin(...args); return token; },
        settle() { throw busy(); },
      },
    };
    const send = observation => async () => {
      sends++;
      observation.attempted++;
      observation.write_attempted = true;
      if (status === undefined) throw new OperationExecutorError("api_unavailable", { outcome_uncertain: true, request_attempted: true });
      observation.write_response_status = status;
      observation.last_status = status;
      observation.successful_write_response = status < 300;
      return { status, headers: {}, body: null, media_type: "application/json" };
    };
    try {
      const result = await run(parts, {}, async observation => {
        await dispatchWrite(parts, ticket, context, observation, send(observation));
        return { completed: true };
      });
      const response = JSON.parse(result.text);
      assert.equal(response.code, status === undefined ? "api_unavailable" : "write_journal_busy");
      assert.equal(response.requests_attempted, 1);
      assert.equal(response.successful_write_response, status !== undefined && status < 300);
      assert.equal(response.write_journal_error.code, "write_journal_busy");
      assert.equal(response.write_journal_error.sqlite_code, 5);
      assert.equal(response.http_status, status);
      if (status === undefined || status === 503) assert.equal(response.outcome_uncertain, true);
      else assert.match(response.message, /write was applied/);
      assert.equal(response.retry_confirmation, undefined);
      assert.deepEqual(journal.get(context, key), { token, active: true });
      const again = await run(parts, {}, async observation => {
        await dispatchWrite(parts, ticket, context, observation, send(observation));
        return {};
      });
      assert.equal(again.code, "write_outcome_uncertain");
      assert.equal(sends, 1);
    } finally {
      if (token) journal.settle(context, key, token, true);
      journal.close();
    }
  });
}

test("a busy journal before dispatch refuses the operation with no tenant request", async () => {
  let sends = 0;
  const parts = { input: { limits }, uncertain: { get() { throw busy(); } } };
  const result = await run(parts, {}, async observation => {
    await dispatchWrite(parts, ticket, context, observation, async () => { sends++; });
    return {};
  });
  const reply = JSON.parse(result.text);
  assert.equal(reply.code, "write_journal_busy");
  assert.equal(reply.requests_attempted, 0);
  assert.equal(reply.successful_write_response, false);
  assert.equal(sends, 0);
});
