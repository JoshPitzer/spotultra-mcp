import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { buildPlan, parsePlanRequest, planView } from "../dist/src/planning/index.js";
import { repeatsPerRecord } from "../dist/src/planning/repeats.js";
import { createRunner } from "./support/runtime.mjs";
import { createRunStore } from "../dist/src/runs/index.js";
import { completed, context, fakeInvoker, listHandlers, otherContext, planningCorpus } from "./fixtures/chains.mjs";
import { itemRows, readAs, running } from "./support/runs.mjs";

const signal = new AbortController().signal;
const limits = JSON.parse(await readFile(new URL("../config/runs/limits.json", import.meta.url), "utf8"));
const reports = [{ id: "m-0", name: "Report 0" }, { id: "m-1", name: "Report 1" }, { id: "m-2", name: "Report 2" }];
const deleteGoal = { operations: ["power-bi/12"] };
const deleteAll = {
  "g1/path_parameters:groupId": { match: { name: "ABC" } },
  "g1/path_parameters:reportId": { set: "all" },
};

function gate() {
  let open;
  const opened = new Promise((resolve) => { open = resolve; });
  return { opened, open };
}

function setup({ now, handlers = {} } = {}) {
  const corpus = planningCorpus();
  const invoker = fakeInvoker(listHandlers({ "power-bi/11": () => completed({ value: reports }), "power-bi/12": () => completed(null), ...handlers }));
  const runner = createRunner({ corpus, invoker, store: createRunStore(now), sleep: async () => {}, wait: async () => {}, ...(now === undefined ? {} : { now }) });
  async function start(answers = deleteAll, extra = {}, as = context) {
    await buildPlan(corpus, parsePlanRequest({ goal: deleteGoal, answers }));
    return runner.handle({ goal: deleteGoal, answers, ...extra }, as, signal);
  }
  const call = (request, as = context) => runner.handle(request, as, signal);
  return { corpus, invoker, runner, start, call };
}

function deleted(invoker) {
  return invoker.sent.filter((entry) => entry.id === "power-bi/12").map((entry) => entry.values["path:reportId"]);
}

test("a start whose wait runs out before the run stops replies running without wait_seconds, and the run goes on to its confirmation without a further call", async () => {
  const { runner, start, call } = setup();
  const started = await start();
  assert.deepEqual([started.status, started.wait_seconds], [running, undefined]);
  await runner.idle();
  const waiting = await call({ run_id: started.run_id, status: true });
  assert.equal(waiting.status, "needs_confirmation");
  assert.equal(waiting.wait_seconds, undefined);
  const confirmed = await call({ run_id: started.run_id, confirm: waiting.confirmation.digest });
  assert.equal(confirmed.status, running);
  await runner.idle();
  const done = await call({ run_id: started.run_id, status: true });
  assert.equal(done.status, "completed");
  assert.equal(done.item_count, reports.length);
});

test("status while the run works replies running with its progress and changes nothing, and every other mode but read and cancel is refused as busy", async () => {
  const held = gate();
  const reached = gate();
  const { invoker, runner, start, call } = setup({ handlers: { "power-bi/12": async (values) => { if (values["path:reportId"] === "m-1") { reached.open(); await held.opened; } return completed(null); } } });
  const started = await start();
  await runner.idle();
  const waiting = await call({ run_id: started.run_id, status: true });
  await call({ run_id: started.run_id, confirm: waiting.confirmation.digest });
  await reached.opened;
  const working = await call({ run_id: started.run_id, status: true });
  assert.deepEqual([working.status, working.wait_seconds, working.item_count], [running, limits.wait_seconds, reports.length]);
  assert.deepEqual(await call({ run_id: started.run_id, status: true }), working);
  assert.equal((await call({ run_id: started.run_id, read: { items: true } })).total, reports.length);
  await assert.rejects(call({ run_id: started.run_id, continue: true }), { code: "run_busy" });
  await assert.rejects(call({ run_id: started.run_id, discard: true }), { code: "run_busy" });
  held.open();
  await runner.idle();
  const done = await call({ run_id: started.run_id, status: true });
  assert.equal(done.status, "completed");
  assert.deepEqual(deleted(invoker), reports.map((report) => report.id));
});

function capped() {
  const caps = [];
  let expire;
  let begun = gate();
  const wait = (milliseconds, timer) => {
    caps.push(milliseconds);
    const current = begun;
    begun = gate();
    return new Promise((resolve, reject) => {
      expire = resolve;
      timer?.addEventListener("abort", () => reject(timer.reason), { once: true });
      current.open();
    });
  };
  return { caps, wait, next: () => begun.opened, expire: () => expire() };
}

function waitSetup(handlers) {
  const corpus = planningCorpus();
  const invoker = fakeInvoker(listHandlers({ "power-bi/11": () => completed({ value: reports }), "power-bi/12": () => completed(null), ...handlers }));
  const cap = capped();
  const runner = createRunner({ corpus, invoker, store: createRunStore(), sleep: async () => {}, wait: cap.wait });
  async function start() {
    await buildPlan(corpus, parsePlanRequest({ goal: deleteGoal, answers: deleteAll }));
    return runner.handle({ goal: deleteGoal, answers: deleteAll }, context, signal);
  }
  const call = (request, as = signal) => runner.handle(request, context, as);
  return { invoker, runner, cap, start, call };
}

test("wait holds the call until the run stops for the person or ends, and replies without wait_seconds", async () => {
  const { runner, cap, start, call } = waitSetup();
  const started = await start();
  const waiting = await call({ run_id: started.run_id, wait: true });
  assert.equal(waiting.status, "needs_confirmation");
  assert.equal(waiting.wait_seconds, undefined);
  assert.deepEqual(cap.caps, [limits.wait_max_ms]);
  const done = await call({ run_id: started.run_id, confirm: waiting.confirmation.digest });
  assert.equal(done.status, "completed");
  assert.equal(done.wait_seconds, undefined);
  assert.equal(done.item_count, reports.length);
  await runner.idle();
  assert.deepEqual(await call({ run_id: started.run_id, wait: true }), await call({ run_id: started.run_id, status: true }));
});

test("a confirm on a run still working after the cap replies running without wait_seconds, and the next wait gets the end", async () => {
  const held = gate();
  const { invoker, runner, cap, start, call } = waitSetup({ "power-bi/12": async (values) => { if (values["path:reportId"] === "m-1") await held.opened; return completed(null); } });
  const started = await start();
  const capping = cap.next();
  const pending = call({ run_id: started.run_id, confirm: started.confirmation.digest });
  await capping;
  cap.expire();
  const working = await pending;
  assert.deepEqual([working.status, working.wait_seconds, working.item_count], [running, undefined, reports.length]);
  const waiting = cap.next();
  const next = call({ run_id: started.run_id, wait: true });
  await waiting;
  held.open();
  assert.equal((await next).status, "completed");
  await runner.idle();
  assert.deepEqual(deleted(invoker), reports.map((report) => report.id));
});

test("cancelling a wait call ends the wait with the run's current view but does not stop the run", async () => {
  const held = gate();
  const { runner, cap, start, call } = waitSetup({ "power-bi/12": async () => { await held.opened; return completed(null); } });
  const started = await start();
  const confirming = cap.next();
  const confirmed = call({ run_id: started.run_id, confirm: started.confirmation.digest });
  await confirming;
  cap.expire();
  assert.equal((await confirmed).status, running);
  const caller = new AbortController();
  const waiting = cap.next();
  const pending = call({ run_id: started.run_id, wait: true }, caller.signal);
  await waiting;
  caller.abort(new Error("gone"));
  assert.equal((await pending).status, running);
  assert.equal((await call({ run_id: started.run_id, status: true })).status, running);
  held.open();
  await runner.idle();
  assert.equal((await call({ run_id: started.run_id, status: true })).status, "completed");
});

test("the start holds the call like wait and replies once the run stops for the person", async () => {
  const { cap, start } = waitSetup();
  const started = await start();
  assert.equal(started.status, "needs_confirmation");
  assert.equal(started.wait_seconds, undefined);
  assert.deepEqual(cap.caps, [limits.wait_max_ms]);
});

test("a read-only run that completes returns its goal's results in the reply from the start and from wait, and status does not", async () => {
  const corpus = planningCorpus();
  const stages = [{ id: "s0", displayName: "Development" }, { id: "s1", displayName: "Test" }];
  const invoker = fakeInvoker(listHandlers({ "fabric/46": () => completed({ value: stages }), "fabric/45": (values) => completed({ id: values["path:stageId"] }) }));
  const runner = createRunner({ corpus, invoker, store: createRunStore(), sleep: async () => {}, wait: capped().wait });
  const goal = { operations: ["fabric/45"] };
  const answers = { "g1/path_parameters:stageId": { set: "all" } };
  await buildPlan(corpus, parsePlanRequest({ goal, answers }));
  const started = await runner.handle({ goal, answers }, context, signal);
  assert.equal(started.status, "completed");
  const expected = await runner.handle({ run_id: started.run_id, read: { step: "g1" } }, context, signal);
  const page = { total: expected.total, records: expected.records ?? expected.results };
  assert.deepEqual(started.goal_results, { g1: page });
  assert.deepEqual(expected.results.map((entry) => [entry.item, entry.outcome]), [["Development", "completed"], ["Test", "completed"]]);
  assert.deepEqual((await runner.handle({ run_id: started.run_id, wait: true }, context, signal)).goal_results, { g1: page });
  assert.equal((await runner.handle({ run_id: started.run_id, status: true }, context, signal)).goal_results, undefined);
});

test("a read that runs once beside a set returns its own result, not one empty row for each record of the set", async () => {
  const corpus = planningCorpus();
  const stages = [{ id: "s0", displayName: "Development" }, { id: "s1", displayName: "Test" }];
  const invoker = fakeInvoker(listHandlers({ "fabric/46": () => completed({ value: stages }), "fabric/45": (values) => completed({ id: values["path:stageId"] }), "fabric/60": () => completed({ definition: "held once" }, { result: { definition: "held once" } }) }));
  const runner = createRunner({ corpus, invoker, store: createRunStore(), sleep: async () => {}, wait: capped().wait });
  const goal = { operations: ["fabric/45", "fabric/60"] };
  const answers = { "g1/path_parameters:stageId": { set: "all" } };
  const plan = await buildPlan(corpus, parsePlanRequest({ goal, answers }));
  assert.deepEqual(plan.set.once, ["g2"]);
  const started = await runner.handle({ goal, answers }, context, signal);
  assert.equal(started.status, "completed");
  const read = await runner.handle({ run_id: started.run_id, read: { step: "g2" } }, context, signal);
  assert.equal(read.total, 1);
  assert.deepEqual(read.results.map((entry) => [Object.hasOwn(entry, "item"), entry.outcome]), [[false, "completed"]]);
  assert.deepEqual(read.results[0].result, { definition: "held once" });
  assert.deepEqual(started.goal_results.g2, { total: 1, records: read.results });
  assert.equal(invoker.sent.filter((entry) => entry.id === "fabric/60").length, 1);
});

test("a run that writes carries no goal_results when it completes", async () => {
  const { start, call } = waitSetup();
  const started = await start();
  const done = await call({ run_id: started.run_id, confirm: started.confirmation.digest });
  assert.equal(done.status, "completed");
  assert.equal(done.goal_results, undefined);
});

test("the wait cap is the limit composition passes, and wait_max_ms when it passes none", async () => {
  for (const [given, cap] of [[() => 1234, 1234], [() => undefined, limits.wait_max_ms], [undefined, limits.wait_max_ms]]) {
    const { caps, wait } = capped();
    const corpus = planningCorpus();
    const invoker = fakeInvoker(listHandlers({ "power-bi/11": () => completed({ value: reports }), "power-bi/12": () => completed(null) }));
    const runner = createRunner({ corpus, invoker, store: createRunStore(), sleep: async () => {}, wait, ...(given === undefined ? {} : { waitLimit: given }) });
    await buildPlan(corpus, parsePlanRequest({ goal: deleteGoal, answers: deleteAll }));
    const started = await runner.handle({ goal: deleteGoal, answers: deleteAll }, context, signal);
    assert.equal(started.status, "needs_confirmation");
    assert.deepEqual(caps, [cap]);
  }
});

test("wait is refused alongside another mode", async () => {
  const { start, call } = waitSetup();
  const started = await start();
  await assert.rejects(call({ run_id: started.run_id, wait: true, status: true }), { code: "run_request_invalid" });
});

test("a stop at a question is carried on by answers, which reply running, and the run goes on to its confirmation", async () => {
  const { runner, start, call } = setup();
  const unknown = { ...deleteAll, "g1/path_parameters:groupId": { match: { name: "ABD" } } };
  const started = await start(unknown);
  assert.equal(started.status, running);
  await runner.idle();
  const asked = await call({ run_id: started.run_id, status: true });
  assert.equal(asked.status, "needs_answer");
  const answered = await call({ run_id: started.run_id, answers: { "g1/path_parameters:groupId": deleteAll["g1/path_parameters:groupId"] } });
  assert.equal(answered.status, running);
  await runner.idle();
  assert.equal((await call({ run_id: started.run_id, status: true })).status, "needs_confirmation");
});

test("cancel ends the run's work at its next request: the run ends stopped with the reason cancelled, the write cut off is uncertain, and nothing is sent again", async () => {
  const reached = gate();
  const { invoker, runner, start, call } = setup();
  const send = invoker.send;
  invoker.send = async (entry, as, cut) => {
    if (entry.display.body?.["path:reportId"] !== "m-1") return send(entry, as, cut);
    reached.open();
    return new Promise((_, reject) => cut.addEventListener("abort", () => reject(cut.reason), { once: true }));
  };
  const started = await start();
  await runner.idle();
  const waiting = await call({ run_id: started.run_id, status: true });
  await call({ run_id: started.run_id, confirm: waiting.confirmation.digest });
  await reached.opened;
  const cancelled = await call({ run_id: started.run_id, cancel: true });
  assert.deepEqual([cancelled.status, cancelled.error.code, cancelled.wait_seconds], ["stopped", limits.cancelled_reason, undefined]);
  assert.match(JSON.stringify(cancelled), /uncertain/u);
  assert.deepEqual(deleted(invoker), ["m-0"]);
  await assert.rejects(call({ run_id: started.run_id, continue: true }), { code: "run_not_waiting" });
  await runner.idle();
  assert.deepEqual(deleted(invoker), ["m-0"]);
});

test("a start made again with the same start_token starts nothing and replies with the run the first one started, for the same account only", async () => {
  const held = gate();
  const { invoker, runner, start } = setup({ handlers: { "power-bi/11": async () => { await held.opened; return completed({ value: reports }); } } });
  const first = await start(deleteAll, { start_token: "a1" });
  const again = await start(deleteAll, { start_token: "a1" });
  assert.equal(again.run_id, first.run_id);
  assert.equal(again.status, running);
  const other = await start(deleteAll, { start_token: "a1" }, otherContext);
  assert.notEqual(other.run_id, first.run_id);
  const fresh = await start(deleteAll, { start_token: "a2" });
  assert.notEqual(fresh.run_id, first.run_id);
  held.open();
  await runner.idle();
  assert.equal((await start(deleteAll, { start_token: "a1" })).run_id, first.run_id);
  assert.equal(invoker.sent.filter((entry) => entry.id === "power-bi/11").length, 3);
  await assert.rejects(start(deleteAll, { start_token: "" }), { code: "run_request_invalid" });
});

test("a new run starts even when all 32 earlier runs are busy, and memory-only reviews survive cache pressure", async () => {
  let time = 0;
  const held = gate();
  const { runner, start, call } = setup({ now: () => time, handlers: { "power-bi/11": async () => { await held.opened; return completed({ value: reports }); } } });
  const runs = [];
  for (let count = 0; count < limits.run_cache_target; count += 1) runs.push(await start());
  runs.push(await start());
  assert.equal(runs.at(-1).status, running);
  time += limits.finished_run_ttl_ms * 2;
  assert.equal((await call({ run_id: runs[0].run_id, status: true })).status, running);
  held.open();
  await runner.idle();
  time += limits.finished_run_ttl_ms - 1;
  assert.ok((await call({ run_id: runs[0].run_id, read: { items: true } })).items.length);
  const next = await start();
  await runner.idle();
  assert.equal((await call({ run_id: next.run_id, status: true })).status, "needs_confirmation");
  await call({ run_id: runs[0].run_id, status: true });
  await runner.idle();
  assert.equal((await call({ run_id: runs[0].run_id, status: true })).status, "needs_confirmation");
  time += 1;
  await call({ run_id: runs[1].run_id, status: true });
  await runner.idle();
  assert.equal((await call({ run_id: runs[1].run_id, status: true })).status, "needs_confirmation");
});

test("a run whose plan does not repeat the goal for each record works inside the call, never replies running, and status gives its view", async () => {
  const { corpus, call } = setup({ now: () => 0 });
  const one = { operations: ["power-bi/12"] };
  const answers = { "g1/path_parameters:groupId": deleteAll["g1/path_parameters:groupId"], "g1/path_parameters:reportId": { match: { name: "Report 1" } } };
  const plan = await buildPlan(corpus, parsePlanRequest({ goal: one, answers }));
  assert.equal(plan.set, undefined);
  const waiting = await call({ goal: one, answers });
  assert.equal(waiting.status, "needs_confirmation");
  assert.equal(waiting.wait_seconds, undefined);
  assert.deepEqual(await call({ run_id: waiting.run_id, status: true }), waiting);
  const done = await call({ run_id: waiting.run_id, confirm: waiting.confirmation.digest });
  assert.equal(done.status, "completed");
  assert.deepEqual(await call({ run_id: waiting.run_id, cancel: true }), done);
});

test("cancel on a run waiting for the person ends it stopped with the reason cancelled and sends nothing, and on a run that has ended it changes nothing", async () => {
  const { invoker, runner, start, call } = setup({ now: () => 0 });
  const started = await start();
  await runner.idle();
  const waiting = await call({ run_id: started.run_id, status: true });
  assert.equal(waiting.status, "needs_confirmation");
  const cancelled = await call({ run_id: started.run_id, cancel: true });
  assert.deepEqual([cancelled.status, cancelled.error.code, cancelled.confirmation], ["stopped", limits.cancelled_reason, undefined]);
  await assert.rejects(call({ run_id: started.run_id, confirm: waiting.confirmation.digest }), { code: "confirmation_mismatch" });
  assert.deepEqual(await call({ run_id: started.run_id, cancel: true }), cancelled);
  assert.deepEqual(deleted(invoker), []);
  const asked = await start({ ...deleteAll, "g1/path_parameters:groupId": { match: { name: "ABD" } } });
  await runner.idle();
  assert.equal((await call({ run_id: asked.run_id, status: true })).status, "needs_answer");
  const ended = await call({ run_id: asked.run_id, cancel: true });
  assert.deepEqual([ended.status, ended.error.code, ended.questions], ["stopped", limits.cancelled_reason, undefined]);
});

test("an error the run's work does not expect pauses the run with the error, and continue takes it up again", async () => {
  let failing = true;
  const { invoker, runner, start, call } = setup({ handlers: { "power-bi/11": () => { if (failing) throw new Error("sign-in expired"); return completed({ value: reports }); } } });
  const started = await start();
  await runner.idle();
  const paused = await call({ run_id: started.run_id, status: true });
  assert.deepEqual([paused.status, paused.error.code], ["paused", "run_work_failed"]);
  assert.match(paused.error.message, /continue the run/u);
  failing = false;
  const resumed = await call({ run_id: started.run_id, continue: true });
  assert.equal(resumed.status, running);
  await runner.idle();
  const waiting = await call({ run_id: started.run_id, status: true });
  assert.equal(waiting.status, "needs_confirmation", JSON.stringify(waiting.error));
  await call({ run_id: started.run_id, confirm: waiting.confirmation.digest });
  await runner.idle();
  assert.equal((await call({ run_id: started.run_id, status: true })).status, "completed");
  assert.deepEqual(deleted(invoker), reports.map((report) => report.id));
});

test("the plan of a run that repeats its goal for each record says the run is carried outside the call, and a plan without a set says nothing of it", async () => {
  const { corpus } = setup();
  const repeated = await buildPlan(corpus, parsePlanRequest({ goal: deleteGoal, answers: deleteAll }));
  assert.equal(repeated.set.fills, false);
  assert.equal(repeatsPerRecord(repeated), true);
  assert.equal(planView(repeated).set, undefined);
  const one = { operations: ["power-bi/12"] };
  const single = await buildPlan(corpus, parsePlanRequest({ goal: one, answers: { "g1/path_parameters:groupId": deleteAll["g1/path_parameters:groupId"], "g1/path_parameters:reportId": { match: { name: "Report 1" } } } }));
  assert.equal(single.set, undefined);
  assert.equal(repeatsPerRecord(single), false);
});

async function stageRun(handlers) {
  const corpus = planningCorpus();
  const invoker = fakeInvoker(listHandlers({ "fabric/46": () => completed({ value: [{ id: 0, displayName: "Dev stage" }, { id: 1, displayName: "Test stage" }] }), ...handlers }));
  const sleeps = [];
  const runner = createRunner({ corpus, invoker, store: createRunStore(), sleep: async (milliseconds) => { sleeps.push(milliseconds); await new Promise((resolve) => setImmediate(resolve)); }, wait: async () => {} });
  const goal = { operations: ["fabric/45"] };
  const answers = { "g1/path_parameters:stageId": { set: "all" } };
  const plan = await buildPlan(corpus, parsePlanRequest({ goal, answers }));
  assert.equal(plan.set.fills, false);
  const started = await runner.handle({ goal, answers }, context, signal);
  const call = (request) => runner.handle(request, context, signal);
  return { invoker, runner, sleeps, started, call };
}

test("a read that the service answers in progress, with an operation to follow, is followed by the run itself at the configured pace until it ends", async () => {
  let polls = 0;
  const { invoker, runner, sleeps, started, call } = await stageRun({
    "fabric/45": (_values, _count, entry) => ({ status: "in_progress", sent: true, http_status: 202, continuation: { composed: entry, status: 202, operation_id: "op-1" } }),
    resume: (next) => { polls += 1; return polls % 3 === 0 ? completed({ ok: true }, { result: { response: { ok: true } } }) : { status: "in_progress", sent: true, http_status: 202, continuation: next }; },
  });
  assert.equal(started.status, running);
  await runner.idle();
  const done = await call({ run_id: started.run_id, status: true });
  assert.equal(done.status, "completed", JSON.stringify(done.error));
  assert.equal(invoker.sent.filter((entry) => entry.id === "fabric/45" && !entry.resumed).length, 2);
  assert.ok(sleeps.filter((milliseconds) => milliseconds === limits.state_poll_delay_ms).length >= 2);
});

test("while the run follows a job, its view names the step and the record it is waiting on, and names none once it ends", async () => {
  const held = gate();
  const reached = gate();
  const { runner, started, call } = await stageRun({
    "fabric/45": (_values, _count, entry) => ({ status: "in_progress", sent: true, http_status: 202, continuation: { composed: entry, status: 202, operation_id: "op-1" } }),
    resume: async () => { reached.open(); await held.opened; return completed({ ok: true }, { result: { response: { ok: true } } }); },
  });
  await reached.opened;
  const working = await call({ run_id: started.run_id, status: true });
  assert.equal(working.status, running);
  assert.equal(working.waiting_on, undefined);
  assert.deepEqual([working.items, working.counts.steps.g1.in_progress], [undefined, 1], JSON.stringify(working));
  const listed = await call({ run_id: started.run_id, read: { items: true } });
  assert.equal(listed.items.filter((item) => item.outcomes.g1 === "in_progress").length, 1, JSON.stringify(listed));
  held.open();
  await runner.idle();
  const done = await call({ run_id: started.run_id, status: true });
  assert.equal(done.status, "completed", JSON.stringify(done.error));
  assert.equal(itemRows(done).some((item) => item.outcome === "in_progress"), false);
});

test("a read that the service answers in progress with nothing to follow is read again by the run itself, after the configured wait each time, until it completes", async () => {
  let reads = 0;
  const { invoker, runner, sleeps, started, call } = await stageRun({
    "fabric/45": () => { reads += 1; return reads <= 4 ? { status: "in_progress", sent: true, http_status: 202 } : completed({ ok: true }, { result: { response: { ok: true } } }); },
  });
  assert.equal(started.status, running);
  await runner.idle();
  const done = await call({ run_id: started.run_id, status: true });
  assert.equal(done.status, "completed", JSON.stringify(done.error));
  assert.equal(invoker.sent.filter((entry) => entry.id === "fabric/45").length, 6);
  assert.ok(limits.state_poll_delay_ms > 0);
  assert.equal(sleeps.filter((milliseconds) => milliseconds === limits.state_poll_delay_ms).length, 4);
});


test("a read that stays in progress is read again with no cap on how many times, and cancel stops it", async () => {
  const { invoker, runner, started, call } = await stageRun({ "fabric/45": () => ({ status: "in_progress", sent: true, http_status: 202 }) });
  while (invoker.sent.filter((entry) => entry.id === "fabric/45").length < 50) await new Promise((resolve) => setImmediate(resolve));
  const cancelled = await call({ run_id: started.run_id, cancel: true });
  assert.deepEqual([cancelled.status, cancelled.error.code], ["stopped", limits.cancelled_reason]);
  await runner.idle();
});

test("while a run works, a record not yet reached is not_started and the record being sent or read is in_progress, and nothing is labelled awaiting_confirmation", async () => {
  const held = gate();
  const { runner, start, call } = setup({ handlers: { "power-bi/12": async (values) => { if (values["path:reportId"] === "m-1") await held.opened; return completed(null); } } });
  const started = await start();
  await runner.idle();
  const waiting = await call({ run_id: started.run_id, status: true });
  await call({ run_id: started.run_id, confirm: waiting.confirmation.digest });
  const listing = () => call({ run_id: started.run_id, read: { items: true } });
  let listed = await listing();
  while (listed.items.find((item) => item.item === "Report 1").outcomes.g1 !== "in_progress") {
    await new Promise((resolve) => setImmediate(resolve));
    listed = await listing();
  }
  const working = await call({ run_id: started.run_id, status: true });
  assert.deepEqual(listed.items.map((item) => item.outcomes.g1), ["completed", "in_progress", "not_started"]);
  assert.equal(JSON.stringify([working, listed]).includes("awaiting_confirmation"), false);
  assert.deepEqual([working.status, working.items, working.counts.steps.g1], [running, undefined, { completed: 1, in_progress: 1, not_started: 1 }]);
  held.open();
  await runner.idle();
  const read = await stageRun({ "fabric/45": () => completed({ ok: true }, { result: { response: { ok: true } } }) });
  const first = await read.call({ run_id: read.started.run_id, status: true });
  assert.equal(JSON.stringify(first).includes("awaiting_confirmation"), false);
  await read.runner.idle();
});

test("a cancel that arrives while the run waits to follow an operation releases what it had not sent and says it was cancelled", async () => {
  const corpus = planningCorpus();
  const invoker = fakeInvoker(listHandlers({
    "power-bi/11": () => completed({ value: reports }),
    "power-bi/12": (values, _count, entry) => values["path:reportId"] === "m-0" ? { status: "in_progress", sent: true, http_status: 202, continuation: { composed: entry, status: 202, operation_id: "op-1" } } : completed(null),
    resume: (next) => ({ status: "in_progress", sent: true, http_status: 202, continuation: next }),
  }));
  let waited;
  const pause = new Promise((resolve) => { waited = resolve; });
  const sleep = (_milliseconds, cut) => new Promise((_, reject) => {
    waited();
    if (cut?.aborted) reject(cut.reason);
    else cut?.addEventListener("abort", () => reject(cut.reason), { once: true });
  });
  const runner = createRunner({ corpus, invoker, store: createRunStore(), sleep, wait: async () => {} });
  await buildPlan(corpus, parsePlanRequest({ goal: deleteGoal, answers: deleteAll }));
  const started = await runner.handle({ goal: deleteGoal, answers: deleteAll }, context, signal);
  await runner.idle();
  const waiting = await runner.handle({ run_id: started.run_id, status: true }, context, signal);
  await runner.handle({ run_id: started.run_id, confirm: waiting.confirmation.digest }, context, signal);
  await pause;
  const cancelled = await runner.handle({ run_id: started.run_id, cancel: true }, context, signal);
  assert.deepEqual([cancelled.status, cancelled.error.code], ["stopped", limits.cancelled_reason]);
  const items = await runner.handle({ run_id: started.run_id, read: { items: true } }, context, signal);
  assert.deepEqual(items.items.map((item) => item.outcomes.g1), ["in_progress", "not_sent", "not_sent"]);
  assert.equal(JSON.stringify(items).includes("awaiting_confirmation"), false);
  assert.match(JSON.stringify(items.items[1]), /cancelled/u);
  assert.deepEqual(deleted(invoker), ["m-0"]);
});

test("a record whose step failed carries the service's code and message in read items as well as in not_completed", async () => {
  const failed = { status: "failed", sent: true, http_status: 200, result: { operation_error: { error_code: "InvalidRequest", error_message: "Notebook content is empty" } } };
  const { runner, start, call } = setup({ handlers: { "power-bi/12": (values) => values["path:reportId"] === "m-1" ? failed : completed(null) } });
  const started = await start();
  await runner.idle();
  const waiting = await call({ run_id: started.run_id, status: true });
  await call({ run_id: started.run_id, confirm: waiting.confirmation.digest });
  await runner.idle();
  const done = await call({ run_id: started.run_id, status: true });
  assert.equal(done.status, "failed");
  assert.equal(done.not_completed, undefined);
  assert.equal(itemRows(done)[1].failures[0].error_code, "InvalidRequest");
  const items = await call({ run_id: started.run_id, read: { items: true } });
  assert.deepEqual(items.items[1].failures, [{ step: "g1", http_status: 200, error_code: "InvalidRequest", error_message: "Notebook content is empty" }]);
});

const signInFailed = { status: "refused", sent: false, error: { code: "delegated_identity_unavailable" } };

test("a sign-in that cannot be used for a read pauses the run with its code, and continue takes it up once the person has signed in again", async () => {
  let signedIn = false;
  const { invoker, runner, start, call } = setup({ handlers: { "power-bi/11": () => signedIn ? completed({ value: reports }) : signInFailed } });
  const started = await start();
  await runner.idle();
  const paused = await call({ run_id: started.run_id, status: true });
  assert.deepEqual([paused.status, paused.error.code], ["paused", "delegated_identity_unavailable"]);
  assert.match(paused.error.message, /sign in again/u);
  signedIn = true;
  assert.equal((await call({ run_id: started.run_id, continue: true })).status, running);
  await runner.idle();
  assert.equal((await call({ run_id: started.run_id, status: true })).status, "needs_confirmation");
  assert.equal(deleted(invoker).length, 0);
});

test("a sign-in that cannot be used for a confirmed write pauses the run, keeps the confirmation, and continue sends that write once without asking again", async () => {
  let signedIn = false;
  const { invoker, runner, start, call } = setup({ handlers: { "power-bi/12": (values) => values["path:reportId"] === "m-1" && !signedIn ? signInFailed : completed(null) } });
  const started = await start();
  await runner.idle();
  const waiting = await call({ run_id: started.run_id, status: true });
  await call({ run_id: started.run_id, confirm: waiting.confirmation.digest });
  await runner.idle();
  const paused = await call({ run_id: started.run_id, status: true });
  assert.deepEqual([paused.status, paused.error.code], ["paused", "delegated_identity_unavailable"]);
  signedIn = true;
  await call({ run_id: started.run_id, continue: true });
  await runner.idle();
  const done = await call({ run_id: started.run_id, status: true });
  assert.equal(done.status, "completed", JSON.stringify(done.error));
  assert.deepEqual(invoker.sent.filter((entry) => entry.id === "power-bi/12" && entry.values["path:reportId"] !== "m-1").map((entry) => entry.values["path:reportId"]), ["m-0", "m-2"]);
  assert.equal(invoker.sent.filter((entry) => entry.id === "power-bi/12" && entry.values["path:reportId"] === "m-1").length, 2);
});

test("a read repeated over a set reads back the conditions on its own list in its first reply, before the list is read", async () => {
  const corpus = planningCorpus();
  const runner = createRunner({ corpus, invoker: fakeInvoker(listHandlers()), store: createRunStore(), sleep: async () => {}, wait: async () => {} });
  const goal = { operations: ["fabric/2"] };
  const answers = { "g1/path_parameters:workspaceId": { set: "all" }, "g1/list": { set: { where: { displayName: { contains: "Sales" } } } } };
  await buildPlan(corpus, parsePlanRequest({ goal, answers }));
  const first = await runner.handle({ goal, answers }, context, signal);
  assert.equal(first.status, "running");
  assert.deepEqual(readAs(first), ["displayName contains \"Sales\", ignoring case and outer spaces; longer texts that hold it are selected too. A record without it is not selected."]);
  await runner.close();
});
