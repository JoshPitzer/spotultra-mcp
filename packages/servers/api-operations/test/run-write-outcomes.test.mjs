import assert from "node:assert/strict";
import test from "node:test";
import { buildPlan, parsePlanRequest } from "../dist/src/planning/index.js";
import { createRunner, createRunStore } from "../dist/src/runs/index.js";
import { readFile } from "node:fs/promises";
import { completed, connectionHandlers, context, fakeInvoker, listHandlers, namedConnections, planningCorpus } from "./fixtures/chains.mjs";
import { running } from "./support/runs.mjs";
import { signal, setup, continuePaused, goal, writes } from "./support/run-scenarios.mjs";

const tools = JSON.parse(await readFile(new URL("../config/tools.json", import.meta.url), "utf8"));

const largeSet = 256;

const abc = { "g1/path_parameters:workspaceId": { match: { displayName: "ABC" } } };

const move = {
  ...abc,
  "g1/body:items": { set: { where: { type: "report" } } },
  "g1/body:targetFolderId": { match: { displayName: "Archive" } },
};

const cloneDelete = {
  "g1/path_parameters:groupId": { match: { name: "ABC" } },
  "g1/path_parameters:reportId": { set: "all" },
  "g1/body:targetWorkspaceId": { match: { name: "XYZ" } },
  "g1/body:name": { from_record: { set: "g1/path_parameters:reportId", member: "name" } },
  "g2/path_parameters:groupId": { same_as: "g1/path_parameters:groupId" },
  "g2/path_parameters:reportId": { same_as: "g1/path_parameters:reportId" },
};

const connectionRef = "g1/path_parameters:connectionId";

const namedHandlers = (records = namedConnections) => connectionHandlers({ "fabric/70": () => completed({ value: records }) });

const byType = (type) => ({ [connectionRef]: { match: { "connectionDetails.type": type } } });

const deleteAll = {
  "g1/path_parameters:groupId": { match: { name: "ABC" } },
  "g1/path_parameters:reportId": { set: "all" },
};

const deleteGoal = goal(["power-bi/12"]);

const manyReports = Array.from({ length: 10 }, (_, index) => ({ id: `m-${index}`, name: `Report ${index}` }));

const ownedByOther = { status: "failed", sent: true, http_status: 403, error: { code: "api_error_response", http_status: 403, error_code: "InsufficientPrivileges", error_message: "The caller is not the owner.", error_text: "x".repeat(4096) } };

function deleteHandlers(failing, records = manyReports, outcome = ownedByOther) {
  return listHandlers({ "power-bi/11": () => completed({ value: records }), "power-bi/12": (values) => failing.includes(values["path:reportId"]) ? outcome : completed(null) });
}

function deletedReports(invoker) {
  return writes(invoker, "power-bi/12").map((entry) => entry.values["path:reportId"]);
}

const acceptedOnly = { status: "accepted", sent: true, http_status: 202 };

const threeReports = manyReports.slice(0, 3);

test("an uncertain write stops the run and is never resent", async () => {
  const { invoker, start, call } = setup(listHandlers({ "fabric/3": () => ({ status: "uncertain", sent: true, error: { code: "operation_timeout_or_cancelled", outcome_uncertain: true } }) }));
  const pending = await start(goal(["fabric/3"]), move);
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(done.status, "stopped");
  assert.equal(done.stop.reason, "uncertain");
  assert.equal(writes(invoker, "fabric/3").length, 1);
  assert.match(done.items[0].notes[0], /never resent/u);
  assert.equal(done.items[1].outcomes.g1, "not_sent");
  await assert.rejects(call({ run_id: pending.run_id, continue: true }), { code: "run_not_waiting" });
  assert.equal(writes(invoker, "fabric/3").length, 1);
});

test("an uncertain write is remembered beyond its run, so a new run of the same request stops instead of sending it", async () => {
  const { invoker, start, call } = setup(listHandlers({ "fabric/3": () => ({ status: "uncertain", sent: true, error: { code: "operation_timeout_or_cancelled", outcome_uncertain: true } }) }));
  const first = await start(goal(["fabric/3"]), move);
  await call({ run_id: first.run_id, confirm: first.confirmation.digest });
  assert.equal(writes(invoker, "fabric/3").length, 1);
  const again = await start(goal(["fabric/3"]), move);
  assert.equal(again.status, "stopped");
  assert.equal(again.stop.reason, "uncertain_earlier");
  assert.match(again.stop.detail, /Read the current state/u);
  assert.equal(again.confirmation, undefined);
  assert.equal(writes(invoker, "fabric/3").length, 1);
});

test("a set's confirmation offers carrying on past refused records as a second digest, and the confirmation's own digest still stops at the first failure", async () => {
  const { invoker, start, call } = setup(deleteHandlers(["m-1"]));
  const pending = await start(deleteGoal, deleteAll);
  assert.equal(pending.status, "needs_confirmation");
  assert.equal(pending.on_failure, undefined);
  assert.equal(pending.counts, undefined);
  assert.match(pending.confirmation.on_failure, /stops at the first record that does not complete/u);
  assert.match(pending.confirmation.skip_failures.digest, /^[a-f0-9]{64}$/u);
  assert.notEqual(pending.confirmation.skip_failures.digest, pending.confirmation.digest);
  assert.match(pending.confirmation.failure_question, /should I stop there or keep working on the other items/u);
  assert.match(pending.confirmation.failure_question, /cannot tell whether a change went through/u);
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(done.status, "failed");
  assert.equal(done.stop.reason, "failed");
  assert.equal(done.on_failure, undefined);
  assert.deepEqual(deletedReports(invoker), ["m-0", "m-1"]);
  assert.deepEqual(done.counts.records, { completed: 1, failed: 1, not_sent: manyReports.length - 2 });
  assert.equal(done.not_completed_count, manyReports.length - 1);
  assert.deepEqual(done.not_completed[0].failures, [{ step: "g1", http_status: 403, code: "api_error_response", error_code: "InsufficientPrivileges", error_message: "The caller is not the owner." }]);
  await assert.rejects(call({ run_id: pending.run_id, confirm: pending.confirmation.skip_failures.digest }), { code: "confirmation_mismatch" });
  assert.equal(deletedReports(invoker).length, 2);
});

test("with the person's choice a refused record is passed over, every other record is attempted once, and the result names the refused record with the service's reason", async () => {
  const { invoker, start, call } = setup(deleteHandlers(["m-1"]));
  const pending = await start(deleteGoal, deleteAll);
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.skip_failures.digest });
  assert.equal(done.status, "failed");
  assert.equal(done.stop.reason, "records_failed");
  assert.equal(done.stop.detail, `1 of ${manyReports.length} records did not complete; not_completed names each with the reason. The other records are done and nothing was sent twice.`);
  assert.match(done.on_failure, /passed over/u);
  assert.deepEqual(deletedReports(invoker), manyReports.map((report) => report.id));
  assert.deepEqual(done.counts, { records: { completed: manyReports.length - 1, failed: 1 }, steps: { g1: { completed: manyReports.length - 1, failed: 1 } } });
  assert.equal(done.not_completed_count, 1);
  assert.deepEqual(done.not_completed, [{ item: "Report 1", id: "m-1", state: "failed", outcomes: { g1: "failed" }, failures: [{ step: "g1", http_status: 403, code: "api_error_response", error_code: "InsufficientPrivileges", error_message: "The caller is not the owner." }] }]);
  const page = await call({ run_id: pending.run_id, read: { not_completed: true } });
  assert.equal(page.total, 1);
  assert.equal(page.not_completed[0].item, "Report 1");
  await assert.rejects(call({ run_id: pending.run_id, continue: true }), { code: "run_not_waiting" });
  await assert.rejects(call({ run_id: pending.run_id, confirm: pending.confirmation.skip_failures.digest }), { code: "confirmation_mismatch" });
  assert.equal(deletedReports(invoker).length, manyReports.length);
});

test("a request that could not be sent for one record is passed over like a refusal, and the other records still run", async () => {
  const unsent = { status: "refused", sent: false, error: { code: "request_too_large" } };
  const { invoker, start, call } = setup(deleteHandlers(["m-0", "m-1", "m-3", "m-4"], manyReports, unsent));
  const pending = await start(deleteGoal, deleteAll);
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.skip_failures.digest });
  assert.equal(done.stop.reason, "records_failed");
  assert.deepEqual(deletedReports(invoker), manyReports.map((report) => report.id));
  assert.deepEqual(done.counts.records, { refused: 4, completed: manyReports.length - 4 });
  assert.deepEqual(done.not_completed.map((entry) => [entry.item, entry.state, entry.failures[0].code]), ["Report 0", "Report 1", "Report 3", "Report 4"].map((name) => [name, "refused", "request_too_large"]));
});

for (const failureCount of [3, manyReports.length]) {
  test(`an approved batch continues across ${failureCount} consecutive failures and accounts for every report`, async () => {
    const failed = manyReports.slice(0, failureCount);
    const { invoker, start, call } = setup(deleteHandlers(failed.map((report) => report.id)));
    const pending = await start(deleteGoal, deleteAll);
    const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.skip_failures.digest });
    assert.equal(done.stop.reason, "records_failed");
    assert.equal(done.counts.records.failed, failureCount);
    assert.equal(done.counts.records.completed ?? 0, manyReports.length - failureCount);
    assert.deepEqual(deletedReports(invoker), manyReports.map((report) => report.id));
    assert.deepEqual(done.not_completed.map((item) => item.id), failed.map((report) => report.id));
    assert.ok(done.not_completed.every((item) => item.failures[0].error_code === "InsufficientPrivileges"));
  });
}

test("an uncertain outcome still stops the run under the choice to carry on, and is never resent", async () => {
  const timeout = { status: "uncertain", sent: true, error: { code: "operation_timeout_or_cancelled", outcome_uncertain: true } };
  const { invoker, start, call } = setup(deleteHandlers(["m-1"], manyReports, timeout));
  const pending = await start(deleteGoal, deleteAll);
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.skip_failures.digest });
  assert.equal(done.status, "stopped");
  assert.equal(done.stop.reason, "uncertain");
  assert.deepEqual(deletedReports(invoker), ["m-0", "m-1"]);
  assert.deepEqual(done.counts.records, { completed: 1, uncertain: 1, not_sent: manyReports.length - 2 });
  assert.equal(done.not_completed[0].state, "uncertain");
  assert.match(done.not_completed[0].notes[0], /never resent/u);
  await assert.rejects(call({ run_id: pending.run_id, continue: true }), { code: "run_not_waiting" });
  const again = await start(deleteGoal, deleteAll);
  assert.equal(again.status, "stopped");
  assert.equal(again.stop.reason, "uncertain_earlier");
  assert.deepEqual(deletedReports(invoker), ["m-0", "m-1"]);
});

test("a throttled record still stops the run under the choice to carry on", async () => {
  const { invoker, start, call } = setup(deleteHandlers(["m-1"], manyReports, { status: "throttled", sent: true, http_status: 429, error: { code: "api_error_response" } }));
  const pending = await start(deleteGoal, deleteAll);
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.skip_failures.digest });
  assert.equal(done.status, "stopped");
  assert.equal(done.stop.reason, "throttled");
  assert.deepEqual(deletedReports(invoker), ["m-0", "m-1"]);
});

test("when a record takes several operations, a refused step skips the rest for that record only and releases its confirmed write", async () => {
  const { invoker, start, call } = setup(listHandlers({
    "power-bi/10": (values) => values["path:reportId"] === "r-2" ? ownedByOther : completed({ id: "copy" }),
    "power-bi/12": () => completed(null),
  }));
  const pending = await start(goal(["power-bi/10", "power-bi/12"]), cloneDelete);
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.skip_failures.digest });
  assert.equal(done.status, "failed");
  assert.equal(done.stop.reason, "records_failed");
  assert.deepEqual(invoker.sent.filter((entry) => entry.id === "power-bi/10" || entry.id === "power-bi/12").map((entry) => [entry.id, entry.values["path:reportId"]]), [["power-bi/10", "r-1"], ["power-bi/12", "r-1"], ["power-bi/10", "r-2"], ["power-bi/10", "r-3"], ["power-bi/12", "r-3"]]);
  assert.deepEqual(done.items.map((item) => [item.item, item.outcomes.g1, item.outcomes.g2]), [["Sales", "completed", "completed"], ["Costs", "failed", "not_sent"], ["Margins", "completed", "completed"]]);
  assert.deepEqual(done.counts, { records: { completed: 2, failed: 1 }, steps: { g1: { completed: 2, failed: 1 }, g2: { completed: 2, not_sent: 1 } } });
  assert.deepEqual(done.not_completed[0].notes, ["Not sent, because an earlier step for this record did not complete."]);
  assert.equal(invoker.released.filter((entry) => entry === "power-bi/12").length, 3 + 2);
});

test("a call cancelled while a set's run works does not stop it: the run ends by itself, and no record is composed or sent twice", async () => {
  const corpus = planningCorpus();
  const cancelled = new AbortController();
  const invoker = fakeInvoker(deleteHandlers(["m-1"]));
  const send = invoker.send;
  invoker.send = async (entry, as) => {
    const outcome = await send(entry, as);
    if (entry.display.body?.["path:reportId"] === "m-1") cancelled.abort();
    return outcome;
  };
  const runner = createRunner({ corpus, invoker, store: createRunStore(), sleep: async () => {}, wait: async () => {} });
  const plan = await buildPlan(corpus, parsePlanRequest({ goal: deleteGoal, answers: deleteAll }));
  const started = await runner.handle({ plan_sha256: plan.plan_sha256, goal: deleteGoal, answers: deleteAll }, context, signal);
  assert.equal(started.status, running);
  await runner.idle();
  const pending = await runner.handle({ run_id: started.run_id, status: true }, context, signal);
  assert.equal(pending.status, "needs_confirmation");
  const composedBefore = invoker.composed.length;
  const confirmed = await runner.handle({ run_id: pending.run_id, confirm: pending.confirmation.skip_failures.digest }, context, cancelled.signal);
  assert.deepEqual([confirmed.status, confirmed.wait_seconds], [running, undefined]);
  await runner.idle();
  assert.equal(cancelled.signal.aborted, true);
  const done = await runner.handle({ run_id: pending.run_id, status: true }, context, signal);
  assert.equal(done.status, "failed");
  assert.equal(done.stop.reason, "records_failed");
  assert.match(done.on_failure, /passed over/u);
  assert.deepEqual(invoker.composed.slice(composedBefore).map((entry) => [entry.id, entry.values["path:reportId"]]), manyReports.map(({ id }) => ["power-bi/12", id]));
  assert.deepEqual(deletedReports(invoker), manyReports.map((report) => report.id));
});

test("a long-running operation that ends failed is passed over with the reason it reported", async () => {
  const ended = { status: "failed", sent: true, http_status: 200, result: { operation_error: { error_code: "OperationFailed", error_message: "The job ended in a failed state." } } };
  const { start, call } = setup(deleteHandlers(["m-2"], manyReports, ended));
  const pending = await start(deleteGoal, deleteAll);
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.skip_failures.digest });
  assert.equal(done.stop.reason, "records_failed");
  assert.deepEqual(done.not_completed, [{ item: "Report 2", id: "m-2", state: "failed", outcomes: { g1: "failed" }, failures: [{ step: "g1", http_status: 200, error_code: "OperationFailed", error_message: "The job ended in a failed state." }] }]);
});

test("a set sent as separate requests carries on past a refused request under the choice, and the confirmation says so", async () => {
  const { invoker, start, call } = setup(listHandlers({ "fabric/3": (values) => values["body:items"].includes("it-1") ? ownedByOther : completed(null) }));
  const pending = await start(goal(["fabric/3"]), move);
  assert.match(pending.confirmation.separate_requests, /the later ones are not sent/u);
  assert.match(pending.confirmation.skip_failures.separate_requests, /2 separate requests of at most 2 each.*the later ones are still sent/u);
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.skip_failures.digest });
  assert.equal(done.stop.reason, "records_failed");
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

test("the run tool describes the choice to carry on and the paged list of records that are not done", () => {
  const run = tools.tools.find((tool) => tool.name === "operation_run");
  assert.match(run.description, /present both choices in everyday English as part of the write approval/u);
  assert.match(run.description, /already specified what to do, repeat their choice/u);
  assert.match(run.description, /skip_failures digest only for an explicit choice/u);
  assert.deepEqual(run.input_schema.properties.read.properties.not_completed, { const: true });
});

test("a set over a write the service only accepts sends every record and ends completed, with accepted counted and stated on each record", async () => {
  const { invoker, start, call } = setup(listHandlers({ "power-bi/11": () => completed({ value: threeReports }), "power-bi/12": () => acceptedOnly }));
  const pending = await start(deleteGoal, deleteAll);
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(done.status, "completed");
  assert.equal(done.stop, undefined);
  assert.deepEqual(deletedReports(invoker), ["m-0", "m-1", "m-2"]);
  assert.deepEqual(done.counts, { records: { accepted: 3 }, steps: { g1: { accepted: 3 } } });
  assert.equal(done.not_completed, undefined);
  assert.equal(done.not_completed_count, undefined);
  assert.ok(done.items.every((item) => item.outcomes.g1 === "accepted" && /cannot see when it finishes/u.test(item.notes[0])));
  await assert.rejects(call({ run_id: pending.run_id, continue: true }), { code: "run_not_waiting" });
  assert.equal(deletedReports(invoker).length, 3);
});

test("accepted writes in a set behave the same under the choice to carry on", async () => {
  const { invoker, start, call } = setup(listHandlers({ "power-bi/11": () => completed({ value: threeReports }), "power-bi/12": () => acceptedOnly }));
  const pending = await start(deleteGoal, deleteAll);
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.skip_failures.digest });
  assert.equal(done.status, "completed");
  assert.deepEqual(deletedReports(invoker), ["m-0", "m-1", "m-2"]);
  assert.deepEqual(done.counts.records, { accepted: 3 });
});

test("a later step that needs an accepted step to have finished is not sent for that record, and the run still reaches the next record", async () => {
  const { invoker, start, call } = setup(listHandlers({ "power-bi/10": (values) => values["path:reportId"] === "r-2" ? completed({ id: "copy" }) : acceptedOnly, "power-bi/12": () => completed(null) }));
  const pending = await start(goal(["power-bi/10", "power-bi/12"]), cloneDelete);
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.deepEqual(invoker.sent.filter((entry) => entry.id === "power-bi/10" || entry.id === "power-bi/12").map((entry) => [entry.id, entry.values["path:reportId"]]), [["power-bi/10", "r-1"], ["power-bi/10", "r-2"], ["power-bi/12", "r-2"], ["power-bi/10", "r-3"]]);
  assert.deepEqual(done.items.map((item) => [item.item, item.outcomes.g1, item.outcomes.g2]), [["Sales", "accepted", "not_sent"], ["Costs", "completed", "completed"], ["Margins", "accepted", "not_sent"]]);
  assert.equal(done.status, "stopped");
  assert.equal(done.stop.reason, "steps_after_accepted");
  assert.match(done.stop.detail, /^2 of 3 records have a later step that was not sent/u);
  assert.deepEqual(done.counts.records, { not_sent: 2, completed: 1 });
  assert.deepEqual(done.not_completed.map((entry) => [entry.item, entry.state]), [["Sales", "not_sent"], ["Margins", "not_sent"]]);
  assert.ok(done.not_completed[0].notes.some((note) => /only accepted by the service/u.test(note)));
  assert.equal(invoker.released.filter((id) => id === "power-bi/12").length, 3 + 1);
});

test("an uncertain outcome between accepted writes still stops the run", async () => {
  const { invoker, start, call } = setup(listHandlers({ "power-bi/11": () => completed({ value: threeReports }), "power-bi/12": (values) => values["path:reportId"] === "m-1" ? { status: "uncertain", sent: true, error: { code: "operation_timeout_or_cancelled", outcome_uncertain: true } } : acceptedOnly }));
  const pending = await start(deleteGoal, deleteAll);
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.skip_failures.digest });
  assert.equal(done.status, "stopped");
  assert.equal(done.stop.reason, "uncertain");
  assert.deepEqual(deletedReports(invoker), ["m-0", "m-1"]);
  assert.deepEqual(done.counts.records, { accepted: 1, uncertain: 1, not_sent: 1 });
});

test("a write in a set that is left in progress with nothing to follow still stops the run", async () => {
  const { invoker, start, call } = setup(listHandlers({ "power-bi/11": () => completed({ value: threeReports }), "power-bi/12": () => ({ status: "in_progress", sent: true, http_status: 202 }) }));
  const pending = await start(deleteGoal, deleteAll);
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(done.status, "stopped");
  assert.equal(done.stop.reason, "in_progress");
  assert.deepEqual(deletedReports(invoker), ["m-0"]);
});

test("an uncertain record attempt in a large set cannot replay", async () => {
  const boundary = largeSet;
  const records = Array.from({ length: boundary + 5 }, (_, index) => ({ id: `u-${index}`, name: `Report ${index}` }));
  const uncertain = { status: "uncertain", sent: true, error: { code: "operation_timeout_or_cancelled", outcome_uncertain: true } };
  const { invoker, start, call } = setup(deleteHandlers([records[boundary].id], records, uncertain));
  const pending = await continuePaused(call, await start(deleteGoal, deleteAll));
  const stopped = await call({ run_id: pending.run_id, confirm: pending.confirmation.skip_failures.digest });
  assert.deepEqual([stopped.status, stopped.stop.reason], ["stopped", "uncertain"]);
  assert.deepEqual(stopped.counts.records, { completed: boundary, uncertain: 1, not_sent: 4 });
  await assert.rejects(call({ run_id: pending.run_id, continue: true }), { code: "run_not_waiting" });
  await assert.rejects(call({ run_id: pending.run_id, confirm: pending.confirmation.skip_failures.digest }), { code: "confirmation_mismatch" });
  const another = await continuePaused(call, await start(deleteGoal, deleteAll));
  assert.deepEqual([another.status, another.stop.reason], ["stopped", "uncertain_earlier"]);
  assert.deepEqual(deletedReports(invoker), records.slice(0, boundary + 1).map(({ id }) => id));
});

test("an empty read selection does not block review of an independent write selection", async () => {
  const { start, call, invoker } = setup({ ...deleteHandlers([]), ...namedHandlers([]) });
  const goal = { operations: ["fabric/72", "power-bi/12"] };
  const answers = {
    "g1/path_parameters:connectionId": { set: "all" },
    "g2/path_parameters:groupId": deleteAll["g1/path_parameters:groupId"],
    "g2/path_parameters:reportId": deleteAll["g1/path_parameters:reportId"],
  };
  const waiting = await start(goal, answers);
  assert.equal(waiting.status, "needs_confirmation", JSON.stringify(waiting.stop));
  assert.deepEqual(waiting.confirmation.sets.map((set) => set.count), [0, manyReports.length]);
  assert.deepEqual(deletedReports(invoker), []);
  const done = await call({ run_id: waiting.run_id, confirm: waiting.confirmation.digest });
  assert.equal(done.status, "completed");
  assert.deepEqual(deletedReports(invoker), manyReports.map((report) => report.id));
});
