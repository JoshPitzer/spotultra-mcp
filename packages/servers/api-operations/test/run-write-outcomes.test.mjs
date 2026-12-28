import assert from "node:assert/strict";
import test from "node:test";
import { buildPlan, parsePlanRequest } from "../dist/src/planning/index.js";
import { createRunner } from "./support/runtime.mjs";
import { createRunStore } from "../dist/src/runs/index.js";
import { readFile } from "node:fs/promises";
import { executionConfig } from "@spotultra/server-core";
import { completed, context, fakeInvoker, listHandlers, planningCorpus } from "./fixtures/chains.mjs";
import { candidateRows, defaultedRows, itemRows, runQuestions, tableRows, targetRows, writeRows, running } from "./support/runs.mjs";
import { signal, setup, continuePaused, goal, writes, deletedReports } from "./support/run-scenarios.mjs";
import { deleteHandlers, namedHandlers } from "./support/run-scenario-builders.mjs";
import { moveAnswers, cloneDeleteAnswers, deleteAllAnswers, buildDeleteGoal, reportRecords, ownershipFailure, byType } from "./fixtures/run-scenarios.mjs";

const tools = JSON.parse(await readFile(new URL("../config/tools.json", import.meta.url), "utf8"));
const runLimits = JSON.parse(await readFile(new URL("../config/runs/limits.json", import.meta.url), "utf8"));

const refusedWrite = executionConfig.invoke.refused_write_message;
const largeSet = 256;

const move = moveAnswers();

const cloneDelete = cloneDeleteAnswers();

const deleteAll = deleteAllAnswers();

const deleteGoal = buildDeleteGoal();

const manyReports = reportRecords();

const ownedByOther = ownershipFailure();

const acceptedOnly = { status: "accepted", sent: true, http_status: 202 };

const threeReports = manyReports.slice(0, 3);
const unfinished = async (call, run) => (await call({ run_id: run.run_id, read: { not_completed: true } })).not_completed;

test("an uncertain write stops the run and is never resent", async () => {
  const { invoker, start, call } = setup(listHandlers({ "fabric/3": () => ({ status: "uncertain", sent: true, error: { code: "operation_timeout_or_cancelled", outcome_uncertain: true } }) }));
  const pending = await start(goal(["fabric/3"]), move);
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(done.status, "stopped");
  assert.equal(done.error.code, "uncertain");
  assert.equal(writes(invoker, "fabric/3").length, 1);
  assert.match(itemRows(done)[0].notes[0], /never resent/u);
  assert.equal(itemRows(done)[1].outcome, "not_sent");
  await assert.rejects(call({ run_id: pending.run_id, continue: true }), { code: "run_not_waiting" });
  assert.equal(writes(invoker, "fabric/3").length, 1);
});

const lost = () => { throw new Error("connection lost"); };
const unsigned = { status: "refused", sent: false, error: { code: "delegated_identity_unavailable" } };
const longRunning = (_values, _count, entry) => ({ status: "in_progress", sent: true, http_status: 202, continuation: { composed: entry, status: 202, operation_id: "op-1" } });
const lab = { "g1/body:displayName": { value: "Lab" } };

for (const { name, handlers, operations, answers, continues, write, attempts } of [
  { name: "a write sent on confirmation", handlers: { "fabric/20": lost }, operations: ["fabric/20"], answers: lab, continues: 0, write: "fabric/20", attempts: 1 },
  { name: "a write sent after a sign-in pause", handlers: { "fabric/20": (_values, count) => count === 1 ? unsigned : count === 2 ? lost() : completed(null) }, operations: ["fabric/20"], answers: lab, continues: 1, write: "fabric/20", attempts: 2 },
  { name: "a write sent after an earlier long-running write", handlers: { "fabric/20": longRunning, resume: () => completed({ id: "ws-new" }), "fabric/8": (_values, count) => count === 1 ? lost() : completed(null) }, operations: ["fabric/20", "fabric/8"], answers: { ...lab, "g2/body:displayName": { value: "Pipeline" } }, continues: 1, write: "fabric/8", attempts: 1 },
  { name: "a write of a set", handlers: listHandlers({ "power-bi/11": () => completed({ value: threeReports }), "power-bi/12": (_values, count) => count === 1 ? lost() : completed(null) }), operations: deleteGoal.operations, answers: deleteAll, continues: 0, write: "power-bi/12", attempts: 1 },
]) {
  test(`${name} whose send throws is uncertain, stops the run and is never resent`, async () => {
    const { invoker, start, call } = setup(handlers);
    const pending = await start(goal(operations), answers);
    let done = await call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
    for (let count = 0; count < continues; count += 1) {
      assert.equal(done.status, "paused");
      done = await call({ run_id: pending.run_id, continue: true });
    }
    assert.equal(writes(invoker, write).length, attempts);
    assert.deepEqual([done.status, done.error.code], ["stopped", "uncertain"]);
    await assert.rejects(call({ run_id: pending.run_id, continue: true }), { code: "run_not_waiting" });
    await assert.rejects(call({ run_id: pending.run_id, confirm: pending.confirmation.digest }), { code: "confirmation_mismatch" });
    assert.equal(writes(invoker, write).length, attempts);
    assert.ok(invoker.released.includes(write));
  });
}

test("an uncertain write is remembered beyond its run, so a new run of the same request stops instead of sending it", async () => {
  const { invoker, start, call } = setup(listHandlers({ "fabric/3": () => ({ status: "uncertain", sent: true, error: { code: "operation_timeout_or_cancelled", outcome_uncertain: true } }) }));
  const first = await start(goal(["fabric/3"]), move);
  await call({ run_id: first.run_id, confirm: first.confirmation.digest });
  assert.equal(writes(invoker, "fabric/3").length, 1);
  const again = await start(goal(["fabric/3"]), move);
  assert.equal(again.status, "stopped");
  assert.equal(again.error.code, "uncertain_earlier");
  assert.match(again.error.message, /Read the current state/u);
  assert.equal(again.confirmation, undefined);
  assert.equal(writes(invoker, "fabric/3").length, 1);
});

test("a set's confirmation offers carrying on past refused records as a second digest, and the confirmation's own digest still stops at the first failure", async () => {
  const { invoker, start, call } = setup(deleteHandlers(["m-1"], manyReports, ownedByOther));
  const pending = await start(deleteGoal, deleteAll);
  assert.equal(pending.status, "needs_confirmation");
  assert.equal(pending.on_failure, undefined);
  assert.equal(pending.counts, undefined);
  assert.equal(pending.confirmation.on_failure, undefined);
  assert.match(pending.confirmation.skip_failures, /^[a-f0-9]{64}$/u);
  assert.notEqual(pending.confirmation.skip_failures, pending.confirmation.digest);
  assert.equal(pending.confirmation.failure_question, undefined);
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(done.status, "failed");
  assert.equal(done.error.code, "failed");
  assert.equal(done.on_failure, undefined);
  assert.deepEqual(deletedReports(invoker), ["m-0", "m-1"]);
  assert.deepEqual(done.counts.records, { completed: 1, failed: 1, not_sent: manyReports.length - 2 });
  assert.equal(done.not_completed_count, manyReports.length - 1);
  assert.equal(done.not_completed, undefined);
  assert.deepEqual((await unfinished(call, pending))[0].failures, [{ step: "g1", http_status: 403, code: "api_error_response", error_code: "InsufficientPrivileges", error_message: "The caller is not the owner." }]);
  await assert.rejects(call({ run_id: pending.run_id, confirm: pending.confirmation.skip_failures }), { code: "confirmation_mismatch" });
  assert.equal(deletedReports(invoker).length, 2);
});

test("with the person's choice a refused record is passed over, every other record is attempted once, and the result names the refused record with the service's reason", async () => {
  const { invoker, start, call } = setup(deleteHandlers(["m-1"], manyReports, ownedByOther));
  const pending = await start(deleteGoal, deleteAll);
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.skip_failures });
  assert.equal(done.status, "failed");
  assert.equal(done.error.code, "records_failed");
  assert.equal(done.error.message, `1 of ${manyReports.length} records did not complete; each is named with the reason on its row in items or, where it has no row, in not_completed. The other records are done and nothing was sent twice.`);
  assert.equal(done.on_failure, undefined);
  assert.deepEqual(deletedReports(invoker), manyReports.map((report) => report.id));
  assert.deepEqual(done.counts, { records: { completed: manyReports.length - 1, failed: 1 }, steps: { g1: { completed: manyReports.length - 1, failed: 1 } } });
  assert.equal(done.not_completed_count, 1);
  assert.equal(done.not_completed, undefined);
  const refused = itemRows(done).find((item) => item.id === "m-1");
  assert.deepEqual([refused.outcome, refused.failures, refused.errors.map((entry) => [entry.step, entry.http_status, entry.error.error_code, entry.error.error_message])], ["failed", undefined, [["g1", 403, "InsufficientPrivileges", "The caller is not the owner."]]]);
  const page = await call({ run_id: pending.run_id, read: { not_completed: true } });
  assert.deepEqual(page.not_completed, [{ item: "Report 1", id: "m-1", state: "failed", outcomes: { g1: "failed" }, notes: [refusedWrite], failures: [{ step: "g1", http_status: 403, code: "api_error_response", error_code: "InsufficientPrivileges", error_message: "The caller is not the owner." }] }]);
  assert.equal(page.total, 1);
  assert.equal(page.not_completed[0].item, "Report 1");
  await assert.rejects(call({ run_id: pending.run_id, continue: true }), { code: "run_not_waiting" });
  await assert.rejects(call({ run_id: pending.run_id, confirm: pending.confirmation.skip_failures }), { code: "confirmation_mismatch" });
  assert.equal(deletedReports(invoker).length, manyReports.length);
});

test("a request that could not be sent for one record is passed over like a refusal, and the other records still run", async () => {
  const unsent = { status: "refused", sent: false, error: { code: "request_too_large" } };
  const { invoker, start, call } = setup(deleteHandlers(["m-0", "m-1", "m-3", "m-4"], manyReports, unsent));
  const pending = await start(deleteGoal, deleteAll);
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.skip_failures });
  assert.equal(done.error.code, "records_failed");
  assert.deepEqual(deletedReports(invoker), manyReports.map((report) => report.id));
  assert.deepEqual(done.counts.records, { refused: 4, completed: manyReports.length - 4 });
  assert.deepEqual((await unfinished(call, pending)).map((entry) => [entry.item, entry.state, entry.failures[0].code]), ["Report 0", "Report 1", "Report 3", "Report 4"].map((name) => [name, "refused", "request_too_large"]));
});

for (const failureCount of [3, manyReports.length]) {
  test(`an approved batch continues across ${failureCount} consecutive failures and accounts for every report`, async () => {
    const failed = manyReports.slice(0, failureCount);
    const { invoker, start, call } = setup(deleteHandlers(failed.map((report) => report.id), manyReports, ownedByOther));
    const pending = await start(deleteGoal, deleteAll);
    const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.skip_failures });
    assert.equal(done.error.code, "records_failed");
    assert.equal(done.counts.records.failed, failureCount);
    assert.equal(done.counts.records.completed ?? 0, manyReports.length - failureCount);
    assert.deepEqual(deletedReports(invoker), manyReports.map((report) => report.id));
    const open = await unfinished(call, pending);
    assert.deepEqual(open.map((item) => item.id), failed.map((report) => report.id));
    assert.ok(open.every((item) => item.failures[0].error_code === "InsufficientPrivileges"));
  });
}

test("an uncertain outcome still stops the run under the choice to carry on, and is never resent", async () => {
  const timeout = { status: "uncertain", sent: true, error: { code: "operation_timeout_or_cancelled", outcome_uncertain: true } };
  const { invoker, start, call } = setup(deleteHandlers(["m-1"], manyReports, timeout));
  const pending = await start(deleteGoal, deleteAll);
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.skip_failures });
  assert.equal(done.status, "stopped");
  assert.equal(done.error.code, "uncertain");
  assert.deepEqual(deletedReports(invoker), ["m-0", "m-1"]);
  assert.deepEqual(done.counts.records, { completed: 1, uncertain: 1, not_sent: manyReports.length - 2 });
  const open = await unfinished(call, pending);
  assert.equal(open[0].state, "uncertain");
  assert.match(open[0].notes[0], /never resent/u);
  await assert.rejects(call({ run_id: pending.run_id, continue: true }), { code: "run_not_waiting" });
  const again = await start(deleteGoal, deleteAll);
  assert.equal(again.status, "stopped");
  assert.equal(again.error.code, "uncertain_earlier");
  assert.deepEqual(deletedReports(invoker), ["m-0", "m-1"]);
});

test("a throttled record still stops the run under the choice to carry on", async () => {
  const { invoker, start, call } = setup(deleteHandlers(["m-1"], manyReports, { status: "throttled", sent: true, http_status: 429, error: { code: "api_error_response" } }));
  const pending = await start(deleteGoal, deleteAll);
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.skip_failures });
  assert.equal(done.status, "stopped");
  assert.equal(done.error.code, "throttled");
  assert.deepEqual(deletedReports(invoker), ["m-0", "m-1"]);
});

test("a run stopped before a confirmed write is sent releases that write and shows it as not sent", async () => {
  let clock = 0;
  const { invoker, start, call } = setup({
    "onelake/92": () => ({ ...acceptedOnly, headers: { "x-ms-copy-id": "copy-1" } }),
    "fabric/20": longRunning,
    resume: () => completed({ id: "ws-new" }),
  }, () => clock);
  const copy = await start(goal(["onelake/92", "onelake/93"]), { "g1/body:source": { value: "source" } });
  const copied = await call({ run_id: copy.run_id, confirm: copy.confirmation.digest });
  const token = copied.outcome.handle_tokens["g2/query_parameters:copyid"];
  const before = invoker.released.filter((entry) => entry === "onelake/93").length;
  const pending = await start(goal(["fabric/20", "onelake/93"]), { ...lab, "g2/query_parameters:copyid": { token } });
  assert.equal((await call({ run_id: pending.run_id, confirm: pending.confirmation.digest })).status, "paused");
  assert.equal(invoker.released.filter((entry) => entry === "onelake/93").length, before);
  clock += runLimits.token_ttl_ms + 1;
  const stopped = await call({ run_id: pending.run_id, continue: true });
  assert.deepEqual([stopped.status, stopped.error.code], ["stopped", "token_unknown"]);
  assert.equal(writes(invoker, "onelake/93").length, 0);
  assert.equal(invoker.released.filter((entry) => entry === "onelake/93").length, before + 1);
  const held = await call({ run_id: pending.run_id, read: { step: "g2" } });
  assert.equal(held.results[0].outcome, "not_sent");
});

test("when a record takes several operations, a refused step skips the rest for that record only and releases its confirmed write", async () => {
  const { invoker, start, call } = setup(listHandlers({
    "power-bi/10": (values) => values["path:reportId"] === "r-2" ? ownedByOther : completed({ id: "copy" }),
    "power-bi/12": () => completed(null),
  }));
  const pending = await start(goal(["power-bi/10", "power-bi/12"]), cloneDelete);
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.skip_failures });
  assert.equal(done.status, "failed");
  assert.equal(done.error.code, "records_failed");
  assert.deepEqual(invoker.sent.filter((entry) => entry.id === "power-bi/10" || entry.id === "power-bi/12").map((entry) => [entry.id, entry.values["path:reportId"]]), [["power-bi/10", "r-1"], ["power-bi/12", "r-1"], ["power-bi/10", "r-2"], ["power-bi/10", "r-3"], ["power-bi/12", "r-3"]]);
  assert.deepEqual(itemRows(done).map((item) => [item.item, item.outcome.g1, item.outcome.g2]), [["Sales", "completed", "completed"], ["Costs", "failed", "not_sent"], ["Margins", "completed", "completed"]]);
  assert.deepEqual(done.counts, { records: { completed: 2, failed: 1 }, steps: { g1: { completed: 2, failed: 1 }, g2: { completed: 2, not_sent: 1 } } });
  assert.deepEqual((await unfinished(call, pending))[0].notes, [refusedWrite, "Not sent, because an earlier step for this record did not complete."]);
  assert.equal(invoker.released.filter((entry) => entry === "power-bi/12").length, 3 + 2);
});

test("a call cancelled while a set's run works does not stop it: the run ends by itself, and no record is composed or sent twice", async () => {
  const corpus = planningCorpus();
  const cancelled = new AbortController();
  const invoker = fakeInvoker(deleteHandlers(["m-1"], manyReports, ownedByOther));
  const send = invoker.send;
  invoker.send = async (entry, as) => {
    const outcome = await send(entry, as);
    if (entry.display.body?.["path:reportId"] === "m-1") cancelled.abort();
    return outcome;
  };
  const runner = createRunner({ corpus, invoker, store: createRunStore(), sleep: async () => {}, wait: async () => {} });
  await buildPlan(corpus, parsePlanRequest({ goal: deleteGoal, answers: deleteAll }));
  const started = await runner.handle({ goal: deleteGoal, answers: deleteAll }, context, signal);
  assert.equal(started.status, running);
  await runner.idle();
  const pending = await runner.handle({ run_id: started.run_id, status: true }, context, signal);
  assert.equal(pending.status, "needs_confirmation");
  const composedBefore = invoker.composed.length;
  const confirmed = await runner.handle({ run_id: pending.run_id, confirm: pending.confirmation.skip_failures }, context, cancelled.signal);
  assert.deepEqual([confirmed.status, confirmed.wait_seconds], [running, undefined]);
  await runner.idle();
  assert.equal(cancelled.signal.aborted, true);
  const done = await runner.handle({ run_id: pending.run_id, status: true }, context, signal);
  assert.equal(done.status, "failed");
  assert.equal(done.error.code, "records_failed");
  assert.equal(done.on_failure, undefined);
  assert.deepEqual(invoker.composed.slice(composedBefore).map((entry) => [entry.id, entry.values["path:reportId"]]), manyReports.map(({ id }) => ["power-bi/12", id]));
  assert.deepEqual(deletedReports(invoker), manyReports.map((report) => report.id));
});

test("a long-running operation that ends failed is passed over with the reason it reported", async () => {
  const ended = { status: "failed", sent: true, http_status: 200, result: { operation_error: { error_code: "OperationFailed", error_message: "The job ended in a failed state." } } };
  const { start, call } = setup(deleteHandlers(["m-2"], manyReports, ended));
  const pending = await start(deleteGoal, deleteAll);
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.skip_failures });
  assert.equal(done.error.code, "records_failed");
  assert.deepEqual(itemRows(done).find((item) => item.id === "m-2").failures, [{ step: "g1", http_status: 200, error_code: "OperationFailed", error_message: "The job ended in a failed state." }]);
  assert.deepEqual(await unfinished(call, pending), [{ item: "Report 2", id: "m-2", state: "failed", outcomes: { g1: "failed" }, failures: [{ step: "g1", http_status: 200, error_code: "OperationFailed", error_message: "The job ended in a failed state." }] }]);
});

test("a set sent as separate requests carries on past a refused request under the choice, and the confirmation says so", async () => {
  const { invoker, start, call } = setup(listHandlers({ "fabric/3": (values) => values["body:items"].includes("it-1") ? ownedByOther : completed(null) }));
  const pending = await start(goal(["fabric/3"]), move);
  assert.deepEqual(pending.confirmation.batches, [2, 2]);
  assert.match(pending.confirmation.skip_failures, /^[a-f0-9]{64}$/u);
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.skip_failures });
  assert.equal(done.error.code, "records_failed");
  assert.deepEqual(writes(invoker, "fabric/3").map((entry) => entry.values["body:items"]), [["it-1", "it-2"], ["it-4"]]);
  assert.deepEqual(done.counts.records, { failed: 1, completed: 1 });
});

test("a write to one record offers no choice to carry on", async () => {
  const { start, call } = setup(namedHandlers());
  const pending = await start(goal(["fabric/71"]), byType("mysql"));
  assert.equal(pending.status, "needs_confirmation");
  assert.equal(pending.confirmation.skip_failures, undefined);
  assert.equal(pending.confirmation.on_failure, undefined);
  assert.equal(pending.confirmation.failure_question, undefined);
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(done.status, "completed");
  assert.equal(done.counts, undefined);
});

test("the run tool offers the paged list of records that are not done", () => {
  const run = tools.tools.find((tool) => tool.name === "operation_run");
  assert.equal(run.input_schema.properties.read.properties.not_completed.const, true);
});

test("a set over a write the service only accepts sends every record and ends completed, with accepted counted and stated on each record", async () => {
  const { invoker, start, call } = setup(listHandlers({ "power-bi/11": () => completed({ value: threeReports }), "power-bi/12": () => acceptedOnly }));
  const pending = await start(deleteGoal, deleteAll);
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(done.status, "completed");
  assert.equal(done.error, undefined);
  assert.deepEqual(deletedReports(invoker), ["m-0", "m-1", "m-2"]);
  assert.deepEqual(done.counts, { records: { accepted: 3 }, steps: { g1: { accepted: 3 } } });
  assert.equal(done.not_completed, undefined);
  assert.equal(done.not_completed_count, undefined);
  assert.ok(itemRows(done).every((item) => item.outcome === "accepted" && /cannot see when it finishes/u.test(item.notes[0])));
  await assert.rejects(call({ run_id: pending.run_id, continue: true }), { code: "run_not_waiting" });
  assert.equal(deletedReports(invoker).length, 3);
});

test("accepted writes in a set behave the same under the choice to carry on", async () => {
  const { invoker, start, call } = setup(listHandlers({ "power-bi/11": () => completed({ value: threeReports }), "power-bi/12": () => acceptedOnly }));
  const pending = await start(deleteGoal, deleteAll);
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.skip_failures });
  assert.equal(done.status, "completed");
  assert.deepEqual(deletedReports(invoker), ["m-0", "m-1", "m-2"]);
  assert.deepEqual(done.counts.records, { accepted: 3 });
});

test("a later step that needs an accepted step to have finished is not sent for that record, and the run still reaches the next record", async () => {
  const { invoker, start, call } = setup(listHandlers({ "power-bi/10": (values) => values["path:reportId"] === "r-2" ? completed({ id: "copy" }) : acceptedOnly, "power-bi/12": () => completed(null) }));
  const pending = await start(goal(["power-bi/10", "power-bi/12"]), cloneDelete);
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.deepEqual(invoker.sent.filter((entry) => entry.id === "power-bi/10" || entry.id === "power-bi/12").map((entry) => [entry.id, entry.values["path:reportId"]]), [["power-bi/10", "r-1"], ["power-bi/10", "r-2"], ["power-bi/12", "r-2"], ["power-bi/10", "r-3"]]);
  assert.deepEqual(itemRows(done).map((item) => [item.item, item.outcome.g1, item.outcome.g2]), [["Sales", "accepted", "not_sent"], ["Costs", "completed", "completed"], ["Margins", "accepted", "not_sent"]]);
  assert.equal(done.status, "stopped");
  assert.equal(done.error.code, "steps_after_accepted");
  assert.match(done.error.message, /^2 of 3 records have a later step that was not sent/u);
  assert.deepEqual(done.counts.records, { not_sent: 2, completed: 1 });
  const open = await unfinished(call, pending);
  assert.deepEqual(open.map((entry) => [entry.item, entry.state]), [["Sales", "not_sent"], ["Margins", "not_sent"]]);
  assert.ok(open[0].notes.some((note) => /only accepted by the service/u.test(note)));
  assert.equal(invoker.released.filter((id) => id === "power-bi/12").length, 3 + 1);
});

test("an uncertain outcome between accepted writes still stops the run", async () => {
  const { invoker, start, call } = setup(listHandlers({ "power-bi/11": () => completed({ value: threeReports }), "power-bi/12": (values) => values["path:reportId"] === "m-1" ? { status: "uncertain", sent: true, error: { code: "operation_timeout_or_cancelled", outcome_uncertain: true } } : acceptedOnly }));
  const pending = await start(deleteGoal, deleteAll);
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.skip_failures });
  assert.equal(done.status, "stopped");
  assert.equal(done.error.code, "uncertain");
  assert.deepEqual(deletedReports(invoker), ["m-0", "m-1"]);
  assert.deepEqual(done.counts.records, { accepted: 1, uncertain: 1, not_sent: 1 });
});

test("a write in a set that is left in progress with nothing to follow still stops the run", async () => {
  const { invoker, start, call } = setup(listHandlers({ "power-bi/11": () => completed({ value: threeReports }), "power-bi/12": () => ({ status: "in_progress", sent: true, http_status: 202 }) }));
  const pending = await start(deleteGoal, deleteAll);
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(done.status, "stopped");
  assert.equal(done.error.code, "in_progress");
  assert.deepEqual(deletedReports(invoker), ["m-0"]);
});

test("an uncertain record attempt in a large set cannot replay", async () => {
  const boundary = largeSet;
  const records = Array.from({ length: boundary + 5 }, (_, index) => ({ id: `u-${index}`, name: `Report ${index}` }));
  const uncertain = { status: "uncertain", sent: true, error: { code: "operation_timeout_or_cancelled", outcome_uncertain: true } };
  const { invoker, start, call } = setup(deleteHandlers([records[boundary].id], records, uncertain));
  const pending = await continuePaused(call, await start(deleteGoal, deleteAll));
  const stopped = await call({ run_id: pending.run_id, confirm: pending.confirmation.skip_failures });
  assert.deepEqual([stopped.status, stopped.error.code], ["stopped", "uncertain"]);
  assert.deepEqual(stopped.counts.records, { completed: boundary, uncertain: 1, not_sent: 4 });
  await assert.rejects(call({ run_id: pending.run_id, continue: true }), { code: "run_not_waiting" });
  await assert.rejects(call({ run_id: pending.run_id, confirm: pending.confirmation.skip_failures }), { code: "confirmation_mismatch" });
  const another = await continuePaused(call, await start(deleteGoal, deleteAll));
  assert.deepEqual([another.status, another.error.code], ["stopped", "uncertain_earlier"]);
  assert.deepEqual(deletedReports(invoker), records.slice(0, boundary + 1).map(({ id }) => id));
});

test("an empty read selection does not block review of an independent write selection", async () => {
  const { start, call, invoker } = setup({ ...deleteHandlers([], manyReports, ownedByOther), ...namedHandlers([]) });
  const goal = { operations: ["fabric/72", "power-bi/12"] };
  const answers = {
    "g1/path_parameters:connectionId": { set: "all" },
    "g2/path_parameters:groupId": deleteAll["g1/path_parameters:groupId"],
    "g2/path_parameters:reportId": deleteAll["g1/path_parameters:reportId"],
  };
  const waiting = await start(goal, answers);
  assert.equal(waiting.status, "needs_confirmation", JSON.stringify(waiting.error));
  assert.deepEqual(waiting.confirmation.sets.map((set) => set.count), [0, manyReports.length]);
  assert.deepEqual(deletedReports(invoker), []);
  const done = await call({ run_id: waiting.run_id, confirm: waiting.confirmation.digest });
  assert.equal(done.status, "completed");
  assert.deepEqual(deletedReports(invoker), manyReports.map((report) => report.id));
});

const twoReports = [{ id: "r-1", name: "Sales" }, { id: "r-2", name: "Costs" }];
const twoDeletes = { operations: ["power-bi/12", "power-bi/12"] };
const twoDeleteAnswers = {
  "g1/path_parameters:groupId": { match: { name: "ABC" } }, "g1/path_parameters:reportId": { match: { name: "Sales" } },
  "g2/path_parameters:groupId": { match: { name: "ABC" } }, "g2/path_parameters:reportId": { match: { name: "Costs" } },
};

test("a run of several goal steps on one item lists every step's target and outcome instead of one step's result", async () => {
  const { invoker, start, call } = setup(deleteHandlers([], twoReports));
  const pending = await start(twoDeletes, twoDeleteAnswers);
  assert.equal(pending.steps, undefined);
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(done.status, "completed");
  assert.deepEqual(deletedReports(invoker), ["r-1", "r-2"]);
  assert.equal(done.result, undefined);
  assert.deepEqual(tableRows(done.steps, "step"), [
    { step: "g1", operation: "power-bi/12", target_name: "Sales", target_id: "r-1", http_status: 200, outcome: "completed" },
    { step: "g2", operation: "power-bi/12", target_name: "Costs", target_id: "r-2", http_status: 200, outcome: "completed" },
  ]);
});

test("a failed step among several goal steps shows in the steps table and keeps its error", async () => {
  const { start, call } = setup(deleteHandlers(["r-2"], twoReports, ownedByOther));
  const pending = await start(twoDeletes, twoDeleteAnswers);
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(done.status, "failed");
  assert.deepEqual(tableRows(done.steps, "step").map((row) => [row.step, row.target_name, row.http_status, row.outcome]), [["g1", "Sales", 200, "completed"], ["g2", "Costs", 403, "failed"]]);
  assert.equal(done.outcome.errors[0].step, "g2");
  assert.equal(done.outcome.errors[0].error.error_code, "InsufficientPrivileges");
});

test("a run of one goal step has no steps table", async () => {
  const { start, call } = setup(deleteHandlers([], twoReports));
  const pending = await start({ operations: ["power-bi/12"] }, { "g1/path_parameters:groupId": { match: { name: "ABC" } }, "g1/path_parameters:reportId": { match: { name: "Sales" } } });
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(done.status, "completed");
  assert.equal(done.steps, undefined);
});

test("a write that the service refuses states the service's reason in the run's error message, and a write that was never sent states why it was not", async () => {
  const refused = { status: "failed", sent: true, http_status: 403, error: { code: "api_error_response", http_status: 403, error_code: "FeatureNotAvailable", error_message: "The feature is not available" } };
  const { start, call } = setup(deleteHandlers(["m-0"], manyReports, refused));
  const pending = await start(deleteGoal, deleteAll);
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.deepEqual([done.status, done.error.code], ["failed", "failed"]);
  assert.equal(done.error.message, "g1 for Report 0 failed: HTTP 403, code FeatureNotAvailable: The feature is not available.");
  const unsent = { status: "refused", sent: false, error: { code: "request_too_large" } };
  const other = setup(deleteHandlers(["m-0"], manyReports, unsent));
  const waiting = await other.start(deleteGoal, deleteAll);
  const stopped = await other.call({ run_id: waiting.run_id, confirm: waiting.confirmation.digest });
  assert.equal(stopped.error.message, "g1 for Report 0 was not sent: code request_too_large.");
});
