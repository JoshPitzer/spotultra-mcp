import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { setImmediate } from "node:timers/promises";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import * as core from "@spotultra/server-core";
import * as runs from "../dist/src/runs/index.js";
import { buildPlan, parsePlanRequest } from "../dist/src/planning/index.js";
import { completed, context, fakeInvoker, listHandlers, planningCorpus } from "./fixtures/chains.mjs";

let state;
const corpus = planningCorpus();
mock.module("@spotultra/server-core", { namedExports: {
  ...core,
  loadOperationCorpus: async () => ({ catalog: { list: () => [] }, sources: {} }),
  createCorpusExecutor: () => ({ invoker: state.invoker, async close() {
    state.events.push("executor");
    await state.executorGate.promise;
    if (state.executorFailure) throw state.executorFailure;
  } }),
} });
mock.module("../dist/src/composition/layers.js", { namedExports: {
  loadApiLayers: async () => ({ kin: corpus.kin, gaps: {} }),
} });
mock.module("../dist/src/composition/planning.js", { namedExports: {
  createPlanningCorpus: () => corpus,
} });
mock.module("../dist/src/runs/index.js", { namedExports: {
  ...runs,
  createRunStore: (...args) => {
    const store = runs.createRunStore(...args);
    return { ...store, clear() { state.events.push("clear"); store.clear(); } };
  },
  createRunDisk: () => ({
    records: async () => [], hold: async () => true,
    record: async (_id, snapshot) => { state.snapshots.push(snapshot()); },
    read: async () => {}, tokens: async () => {}, progress: async () => {}, release: async () => {},
    releaseAll: async () => { state.events.push("disk"); await state.diskGate.promise; state.events.push("released"); },
  }),
  createRunner: (deps) => {
    const runner = runs.createRunner(deps);
    let failureClosing;
    return { ...runner, close: (abortWorkers) => state.runnerFailure ? failureClosing ??= Promise.reject(state.runnerFailure) : runner.close(abortWorkers) };
  },
} });
const { createApiOperationsRuntime } = await import("../dist/src/runtime.js");
const { apiOperationsServer, createApiOperationsServer } = await import("../dist/src/server/index.js");

function setup() {
  state = {
    invoker: fakeInvoker(listHandlers({
      "fabric/46": () => completed({ value: [{ id: "s1", displayName: "Test" }] }),
      "fabric/45": () => completed({ id: "s1" }),
    })),
    events: [], snapshots: [],
    diskGate: Promise.withResolvers(), executorGate: Promise.withResolvers(),
  };
  return { corpus_root: "/unused", downloads_root: "/unused", runs_root: "/unused", credentials: {}, invocation: async () => context, wait_limit: () => 0 };
}

async function pending(promise) {
  let settled = false;
  void promise.then(() => { settled = true; }, () => { settled = true; });
  await setImmediate();
  assert.equal(settled, false);
}

test("authored close drains an operation_run admitted before its invocation context resolves, then releases disk, store and executor", async (t) => {
  const input = setup();
  const identity = Promise.withResolvers();
  const identifying = Promise.withResolvers();
  const executing = Promise.withResolvers();
  const execution = Promise.withResolvers();
  let cut;
  const send = state.invoker.send;
  state.invoker.send = async (entry, as, signal) => {
    cut = signal;
    executing.resolve();
    await execution.promise;
    return send(entry, as, signal);
  };
  const authored = await apiOperationsServer.start({ ...input, invocation: () => { identifying.resolve(); return identity.promise; } });
  const server = authored.createServer();
  const client = new Client({ name: "disposal", version: "0.0.0" });
  t.after(() => Promise.allSettled([client.close(), server.close()]));
  const [requestTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(requestTransport);
  const goal = { operations: ["fabric/45"] };
  const answers = { "g1/path_parameters:stageId": { set: "all" } };
  const plan = await buildPlan(corpus, parsePlanRequest({ goal, answers }));
  const call = client.callTool({ name: "operation_run", arguments: { goal, answers, plan_sha256: plan.plan_sha256 } });
  await identifying.promise;
  const closing = authored.close();
  assert.equal(authored.close(), closing);
  await pending(closing);
  assert.deepEqual(state.events, []);
  identity.resolve(context);
  await executing.promise;
  assert.equal(cut.aborted, false);
  await pending(closing);
  execution.resolve();
  const reply = await call;
  assert.ok(!reply.isError, JSON.stringify(reply));
  while (!state.events.includes("disk")) await setImmediate();
  assert.equal(cut.aborted, false);
  assert.equal(state.snapshots.at(-1).status, "completed");
  assert.deepEqual(state.events, ["disk"]);
  await pending(closing);
  state.diskGate.resolve();
  while (!state.events.includes("executor")) await setImmediate();
  assert.deepEqual(state.events, ["disk", "released", "clear", "executor"]);
  await pending(closing);
  state.executorGate.resolve();
  await closing;
  assert.equal(authored.close(), closing);
  const after = await client.callTool({ name: "operation_run", arguments: { run_id: "a".repeat(32), status: true } });
  assert.equal(after.isError, true);
  assert.match(JSON.stringify(after), /api_runtime_closed/u);
});

for (const executorFails of [false, true]) {
  test(`runtime disposes executor exactly once after runner cleanup failure, executor failure: ${executorFails}`, async () => {
    const input = setup();
    state.runnerFailure = new Error("runner cleanup failed");
    state.executorFailure = executorFails ? new Error("executor close failed") : undefined;
    const runtime = await createApiOperationsRuntime(input);
    const closing = runtime.close();
    const rejected = assert.rejects(closing, (error) => error === (state.executorFailure ?? state.runnerFailure));
    assert.equal(runtime.close(), closing);
    await assert.rejects(runtime.invocation(), { code: "api_runtime_closed" });
    await pending(closing);
    assert.deepEqual(state.events, ["clear", "executor"]);
    state.executorGate.resolve();
    await rejected;
    assert.equal(runtime.close(), closing);
    assert.deepEqual(state.events, ["clear", "executor"]);
  });
}

test("public server keeps passing a resolved context to an injected runner with the original handle contract", async (t) => {
  let handled = 0;
  const server = createApiOperationsServer({
    invocation: async () => context,
    runner: { async handle(request, resolved, signal) {
      handled++;
      assert.equal(resolved, context);
      assert.equal(request.run_id, "a".repeat(32));
      assert.ok(signal instanceof AbortSignal);
      return { status: "completed" };
    } },
  });
  const client = new Client({ name: "compatible-runner", version: "0.0.0" });
  t.after(() => Promise.allSettled([client.close(), server.close()]));
  const [requestTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(requestTransport);
  const reply = await client.callTool({ name: "operation_run", arguments: { run_id: "a".repeat(32), status: true } });
  assert.ok(!reply.isError, JSON.stringify(reply));
  assert.equal(handled, 1);
});

for (const overlap of [false, true]) {
  test(`runtime close owns later direct-use generations, overlapping executor disposal: ${overlap}`, async () => {
    const input = setup();
    state.diskGate.resolve();
    if (!overlap) state.executorGate.resolve();
    const runtime = await createApiOperationsRuntime(input);
    const first = runtime.close();
    if (overlap) {
      while (!state.events.includes("executor")) await setImmediate();
    } else await first;
    assert.equal(runtime.close(), first);
    state.events.length = 0;
    state.diskGate = Promise.withResolvers();
    const executing = Promise.withResolvers();
    const finalize = Promise.withResolvers();
    let cut;
    state.invoker.send = async (_entry, _context, signal) => { cut = signal; executing.resolve(); await finalize.promise; signal.throwIfAborted(); };
    const goal = { operations: ["fabric/45"] };
    const answers = { "g1/path_parameters:stageId": { set: "all" } };
    const plan = await buildPlan(corpus, parsePlanRequest({ goal, answers }));
    await runtime.runner.handle({ goal, answers, plan_sha256: plan.plan_sha256 }, context, new AbortController().signal);
    await executing.promise;
    const second = runtime.close();
    if (overlap) assert.equal(second, first);
    else assert.notEqual(second, first);
    assert.equal(runtime.close(), second);
    await assert.rejects(runtime.invocation(), { code: "api_runtime_closed" });
    assert.equal(cut.aborted, true);
    await pending(second);
    assert.deepEqual(state.events, []);
    finalize.resolve();
    while (!state.events.includes("disk")) await setImmediate();
    await pending(second);
    assert.deepEqual(state.events, ["disk"]);
    state.executorGate.resolve();
    await pending(second);
    state.diskGate.resolve();
    await second;
    assert.deepEqual(state.events, ["disk", "released", "clear"]);
    assert.equal(runtime.close(), second);
  });
}

for (const background of [false, true]) {
  test(`parent close drains a direct ${background ? "background worker" : "foreground call"} admitted during executor disposal without a second close`, async () => {
    const input = setup();
    state.diskGate.resolve();
    const runtime = await createApiOperationsRuntime({ ...input, wait: async () => {} });
    const goal = { operations: [background ? "fabric/45" : "fabric/46"] };
    const request = background ? { goal, answers: { "g1/path_parameters:stageId": { set: "all" } } } : { goal };
    const plan = await buildPlan(corpus, parsePlanRequest(request));
    const executing = Promise.withResolvers();
    const finish = Promise.withResolvers();
    const send = state.invoker.send;
    state.invoker.send = async (entry, as, signal) => {
      executing.resolve(signal);
      await finish.promise;
      return send(entry, as, signal);
    };

    const closing = runtime.close();
    while (!state.events.includes("executor")) await setImmediate();
    state.diskGate = Promise.withResolvers();
    const call = runtime.runner.handle({ ...request, plan_sha256: plan.plan_sha256 }, context, new AbortController().signal);
    const signal = await executing.promise;
    if (background) assert.equal((await call).status, "running");
    state.executorGate.resolve();
    await pending(closing);
    assert.equal(signal.aborted, false);
    finish.resolve();
    await call;
    while (state.events.filter((event) => event === "disk").length < 2) await setImmediate();
    assert.equal(state.snapshots.at(-1).status, "completed");
    await pending(closing);
    state.diskGate.resolve();
    await closing;
    assert.deepEqual(state.events, ["disk", "released", "clear", "executor", "disk", "released", "clear"]);
    assert.equal(runtime.close(), closing);
  });
}
