import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createWriteRecord, OperationExecutorError } from "../dist/src/index.js";
import { createRecordedWrites } from "../dist/src/execution/recorded-write.js";

const context = { tenant_id: "fixture-tenant", account_id: "fixture-account" };
const request = { server: "vendor/store", tool: "run", arguments: { item: "one", text: "DELETE" } };
const outcomeOf = (reply) => reply;

async function record(t) {
  const root = await mkdtemp(join(tmpdir(), "recorded-write-"));
  const cleanup = new AsyncDisposableStack();
  t.after(() => cleanup.disposeAsync());
  cleanup.defer(() => rm(root, { recursive: true, force: true }));
  const open = () => {
    const opened = createWriteRecord(root);
    cleanup.defer(() => opened.close());
    return opened;
  };
  return { open, writes: open() };
}

function sender(writes) {
  const sent = [];
  const send = (outcome, { approval, to = request, as = context } = {}) => writes.send(to, as, approval, async () => { sent.push(outcome); return outcome; }, outcomeOf);
  return { sent, send };
}

const uncertain = { code: "write_outcome_uncertain" };

test("an answered or refused write leaves no record, so the same statement is sent again", async (t) => {
  const { send, sent } = sender((await record(t)).writes);
  for (const outcome of ["answered", "answered", "refused", "refused", "answered"]) assert.deepEqual(await send(outcome), { reply: outcome });
  assert.equal(sent.length, 5);
});

test("an unknown outcome asks before the same statement is sent again, in this process and the next", async (t) => {
  const { writes, open } = await record(t);
  const { send, sent } = sender(writes);
  const lost = await send("unknown");
  assert.equal(lost.reply, "unknown");
  assert.match(lost.retry_confirmation, /^[a-f0-9]{64}$/u);
  assert.match(lost.retry_question, /If it changes something/u);
  assert.doesNotMatch(lost.retry_question, /could perform the action twice/u);
  await assert.rejects(send("answered"), (error) => error instanceof OperationExecutorError && error.code === uncertain.code && error.details.retry_confirmation === lost.retry_confirmation);
  await assert.rejects(send("answered", { approval: "0".repeat(64) }), uncertain);
  await assert.rejects(sender(open()).send("answered"), uncertain);
  assert.deepEqual(sent, ["unknown"]);
  assert.deepEqual(await send("answered", { approval: lost.retry_confirmation }), { reply: "answered" });
  assert.deepEqual(await send("answered"), { reply: "answered" });
});

test("a refusal does not clear an earlier uncertain attempt, and its new confirmation replaces the old one", async (t) => {
  const { send } = sender((await record(t)).writes);
  const lost = await send("unknown");
  const refused = await send("refused", { approval: lost.retry_confirmation });
  assert.notEqual(refused.retry_confirmation, lost.retry_confirmation);
  await assert.rejects(send("answered", { approval: lost.retry_confirmation }), uncertain);
  assert.deepEqual(await send("answered", { approval: refused.retry_confirmation }), { reply: "answered" });
});

test("a confirmation without an uncertain attempt sends nothing", async (t) => {
  const { send, sent } = sender((await record(t)).writes);
  await assert.rejects(send("answered", { approval: "0".repeat(64) }), { code: "retry_confirmation_invalid" });
  assert.deepEqual(sent, []);
});

test("another server, tool, argument or account is another write", async (t) => {
  const { send } = sender((await record(t)).writes);
  await send("unknown");
  for (const other of [{ to: { ...request, server: "vendor/other" } }, { to: { ...request, tool: "other" } }, { to: { ...request, arguments: { ...request.arguments, text: "SELECT" } } }, { as: { ...context, account_id: "another" } }]) {
    assert.deepEqual(await send("answered", other), { reply: "answered" });
  }
  await assert.rejects(send("answered", { to: { ...request, arguments: { text: "DELETE", item: "one" } } }), uncertain);
});

test("an identical write still being sent is refused, and one that throws stays uncertain", async (t) => {
  const { writes } = await record(t);
  const { send } = sender(writes);
  const pending = Promise.withResolvers();
  const first = writes.send(request, context, undefined, () => pending.promise, outcomeOf);
  await assert.rejects(send("answered"), (error) => error.code === uncertain.code && error.details.retry_confirmation === undefined);
  const failure = new Error("fixture failure");
  pending.reject(failure);
  await assert.rejects(first, (error) => error === failure);
  await assert.rejects(send("answered"), (error) => error.code === uncertain.code && typeof error.details.retry_confirmation === "string");
});

test("a reply is returned with the journal's error when its outcome cannot be recorded", async () => {
  const writes = createRecordedWrites({
    get: () => undefined, begin: () => "token", close: () => {},
    settle: () => { throw new OperationExecutorError("write_journal_busy", { storage_operation: "settle" }); },
  });
  for (const outcome of ["answered", "unknown"]) assert.deepEqual(await sender(writes).send(outcome), { reply: outcome, write_journal_error: { code: "write_journal_busy", storage_operation: "settle" } });
});
