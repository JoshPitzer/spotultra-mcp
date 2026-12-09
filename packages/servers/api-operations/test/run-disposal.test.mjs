import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { buildPlan, parsePlanRequest } from "../dist/src/planning/index.js";
import { createRunner, createRunStore } from "../dist/src/runs/index.js";
import { Closing } from "../dist/src/runs/run-errors.js";
import { completed, context, fakeInvoker, listHandlers, planningCorpus } from "./fixtures/chains.mjs";

const signal = new AbortController().signal;
const goal = { operations: ["fabric/45"] };
const answers = { "g1/path_parameters:stageId": { set: "all" } };

function disk(overrides = {}) {
  return {
    hold: async () => true, record: async (_id, snapshot) => { snapshot(); },
    read: async () => {}, tokens: async () => {}, progress: async () => {},
    release: async () => {}, releaseAll: async () => {}, ...overrides,
  };
}

async function setup(extra = {}) {
  const corpus = planningCorpus();
  const invoker = fakeInvoker(listHandlers({
    "fabric/46": () => completed({ value: [{ id: "s1", displayName: "Test" }] }),
    "fabric/45": () => completed({ id: "s1" }),
  }));
  const store = createRunStore();
  const runner = createRunner({ corpus, invoker, store, wait: async () => {}, ...extra });
  const plan = await buildPlan(corpus, parsePlanRequest({ goal, answers }));
  return { runner, invoker, store, request: { goal, answers, plan_sha256: plan.plan_sha256 } };
}

async function pending(promise) {
  let settled = false;
  void promise.then(() => { settled = true; }, () => { settled = true; });
  await setImmediate();
  assert.equal(settled, false);
}

test("close drains a call held before worker registration and its late worker without adding an abort", async () => {
  const holding = Promise.withResolvers();
  const held = Promise.withResolvers();
  const executing = Promise.withResolvers();
  const execution = Promise.withResolvers();
  const releasing = Promise.withResolvers();
  const release = Promise.withResolvers();
  let releases = 0;
  let cut;
  const { runner, invoker, request } = await setup({ disk: disk({
    hold: async () => { holding.resolve(); await held.promise; return true; },
    releaseAll: async () => { releases++; releasing.resolve(); await release.promise; },
  }) });
  const send = invoker.send;
  invoker.send = async (entry, as, signal) => {
    cut = signal;
    executing.resolve();
    await execution.promise;
    return send(entry, as, signal);
  };
  const call = runner.handle(request, context, signal);
  await holding.promise;
  const closing = runner.close();
  assert.equal(runner.close(), closing);
  await pending(closing);
  await assert.rejects(runner.handle(request, context, signal), { code: "api_runtime_closed" });
  held.resolve();
  await executing.promise;
  const started = await call;
  assert.equal(started.status, "running");
  assert.equal(cut.aborted, false);
  await pending(closing);
  assert.equal(releases, 0);
  execution.resolve();
  await releasing.promise;
  assert.equal(cut.aborted, false);
  await pending(closing);
  release.resolve();
  await closing;
  assert.equal(releases, 1);
  assert.equal(runner.close(), closing);
  assert.equal((await runner.handle({ run_id: started.run_id, status: true }, context, signal)).status, "completed");
});

test("close preserves the registered worker Closing abort and waits for its finalization", async () => {
  const executing = Promise.withResolvers();
  const finalize = Promise.withResolvers();
  let cut;
  let releases = 0;
  let records = 0;
  const { runner, invoker, request } = await setup({ disk: disk({
    record: async (_id, snapshot) => { records++; snapshot(); },
    releaseAll: async () => { releases++; },
  }) });
  invoker.send = async (_entry, _as, signal) => {
    cut = signal;
    executing.resolve();
    await finalize.promise;
    signal.throwIfAborted();
  };
  await runner.handle(request, context, signal);
  await executing.promise;
  const before = records;
  const closing = runner.close();
  assert.equal(cut.aborted, true);
  assert.ok(cut.reason instanceof Closing);
  await pending(closing);
  assert.equal(releases, 0);
  finalize.resolve();
  await closing;
  assert.equal(releases, 1);
  assert.equal(records, before);
});

test("rejected admitted calls and disk release failures retain their existing handling", async () => {
  const invocation = Promise.withResolvers();
  const failure = new Error("identity unavailable");
  let releases = 0;
  const { runner, request } = await setup({ disk: disk({ releaseAll: async () => { releases++; throw new Error("disk unavailable"); } }) });
  const call = runner.handleWithInvocation(request, () => invocation.promise, signal);
  const rejected = assert.rejects(call, (error) => error === failure);
  const closing = runner.close();
  await pending(closing);
  invocation.reject(failure);
  await rejected;
  await closing;
  assert.equal(releases, 1);
});

test("close drains foreground execution and the admitted call's final persistence without aborting its caller", async () => {
  const executing = Promise.withResolvers();
  const execution = Promise.withResolvers();
  const persisting = Promise.withResolvers();
  const persisted = Promise.withResolvers();
  let releases = 0;
  const { runner, invoker } = await setup({ disk: disk({
    record: async (_id, snapshot) => {
      if (snapshot().status === "completed") { persisting.resolve(); await persisted.promise; }
    },
    releaseAll: async () => { releases++; },
  }) });
  const send = invoker.send;
  invoker.send = async (...args) => { executing.resolve(); await execution.promise; return send(...args); };
  const goal = { operations: ["fabric/46"] };
  const plan = await buildPlan(planningCorpus(), parsePlanRequest({ goal }));
  const call = runner.handle({ goal, plan_sha256: plan.plan_sha256 }, context, signal);
  await executing.promise;
  const closing = runner.close();
  await pending(closing);
  assert.equal(signal.aborted, false);
  execution.resolve();
  await persisting.promise;
  await pending(closing);
  assert.equal(releases, 0);
  persisted.resolve();
  assert.equal((await call).status, "completed");
  await closing;
  assert.equal(releases, 1);
});

test("a synchronous injected disk release failure stays suppressed by the original cleanup boundary", async () => {
  let releases = 0;
  const { runner } = await setup({ disk: disk({ releaseAll() { releases++; throw new Error("disk unavailable"); } }) });
  const closing = runner.close();
  assert.equal(runner.close(), closing);
  await closing;
  assert.equal(releases, 1);
});

test("direct calls after completed close retain the original status, reads, validation and ownership route", async () => {
  const { runner, request } = await setup();
  const started = await runner.handle(request, context, signal);
  await runner.idle();
  const status = { run_id: started.run_id, status: true };
  const read = { run_id: started.run_id, read: { items: true } };
  const before = await runner.handle(status, context, signal);
  const beforeRead = await runner.handle(read, context, signal);
  const first = runner.close();
  await first;
  assert.equal(runner.close(), first);
  assert.deepEqual(await runner.handle(status, context, signal), before);
  assert.deepEqual(await runner.handle(read, context, signal), beforeRead);
  await assert.rejects(runner.handle({ ...status, cancel: true }, context, signal), { code: "run_request_invalid" });
  await assert.rejects(runner.handle({ run_id: started.run_id }, context, signal), { code: "run_request_invalid" });
  await assert.rejects(runner.handle(status, { ...context, account_id: "another-account" }, signal), { code: "run_unknown" });
  let invocations = 0;
  await assert.rejects(runner.handleWithInvocation(status, async () => { invocations++; return context; }, signal), { code: "api_runtime_closed" });
  assert.equal(invocations, 0);
  const second = runner.close();
  assert.notEqual(second, first);
  assert.equal(runner.close(), second);
  await second;
});

test("direct work admitted after completed close is owned by a later concurrent close", async () => {
  let releases = 0;
  const { runner, request, invoker } = await setup({ disk: disk({ releaseAll: async () => { releases++; } }) });
  const first = runner.close();
  await first;
  const executing = Promise.withResolvers();
  const finalize = Promise.withResolvers();
  let cut;
  invoker.send = async (_entry, _context, signal) => { cut = signal; executing.resolve(); await finalize.promise; signal.throwIfAborted(); };
  await runner.handle(request, context, signal);
  await executing.promise;
  const second = runner.close();
  assert.notEqual(second, first);
  assert.equal(runner.close(), second);
  assert.ok(cut.reason instanceof Closing);
  await pending(second);
  assert.equal(releases, 1);
  finalize.resolve();
  await second;
  assert.equal(releases, 2);
});
