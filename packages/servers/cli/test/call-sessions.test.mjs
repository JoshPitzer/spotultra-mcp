import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { readFileSync } from "node:fs";
import test, { mock } from "node:test";
import { corpusRoot } from "./support/corpus.mjs";
import * as core from "@spotultra/server-core";

const configured = JSON.parse(readFileSync(new URL("../config/operations/operations.json", import.meta.url), "utf8")).operations;
const longRunning = structuredClone((await core.loadOperationCorpus({ corpus_root: corpusRoot })).catalog.longRunning);
const all = [...Object.values(configured).flatMap(Object.values), longRunning.status, longRunning.result];
const corpus = { catalog: { longRunning, entry(id) {
  const operation = all.find((entry) => entry.id === id);
  return { provider: id.split("/")[0], reference_id: id.split("/")[1], contract_sha256: "hash", operation: operation.name, path: operation.path };
} } };
const executorSettings = structuredClone(core.executorSettings);
let state;
mock.module("@spotultra/server-core", { namedExports: {
  ...core,
  executorSettings,
  retainOperationDispatcher: () => ({ close: async () => {} }),
  loadOperationCorpus: async () => corpus,
  randomHex(bytes) {
    assert.equal(bytes, 16);
    state.events.push("random");
    return String(++state.serial);
  },
  createReplacingWriter(root) {
    assert.equal(root, "/downloads");
    return {
      async make(raw) {
        state.events.push("make");
        state.raw = raw;
        if (state.failure === "make") throw state.error;
        return "/downloads/" + raw.join("/");
      },
      async remove(raw) {
        state.events.push("remove");
        assert.equal(raw, state.raw);
        if (state.failure === "remove") throw state.error;
      },
    };
  },
  createCorpusExecutor(input) {
    state.events.push("construct");
    state.inputs.push(input);
    if (state.failure === "construct") throw state.error;
    const executor = { async close() {
      state.events.push("close");
      await state.closeGate;
      if (state.failure === "close") throw state.error;
    } };
    state.executors.push(executor);
    return executor;
  },
} });
const { createCliRuntime } = await import("../dist/src/runtime.js");
const { withCall } = await import("../dist/src/operations/call.js");
const { errors } = await import("../dist/src/shared/errors.js");
const context = { tenant_id: "AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAA", account_id: "account" };
const credentials = { acquire: async () => "token" };
const fetch = async () => { throw new Error("unused"); };
const sleep = async () => {};
const redact = (value) => value;

async function runtime(failure, injected = true) {
  state = { events: [], inputs: [], executors: [], serial: 0, failure, error: new Error(failure) };
  return createCliRuntime({
    corpus_root: "/corpus", catalog_root: "/catalog", downloads_root: "/downloads", credentials, redact,
    ...(injected ? { uncertain_root: "/journal", fetch, sleep } : {}),
    async invocation() {
      state.events.push("identity");
      if (failure === "identity") throw state.error;
      return failure === "invalid" ? {} : context;
    },
  });
}

test("runtime sessions preserve per-call assembly, identity timing, injected objects and cleanup order", async () => {
  const cli = await runtime();
  for (const filesRoot of ["/files", undefined]) {
    assert.equal(await withCall(cli.environment, filesRoot, async (call) => {
      state.events.push("work");
      assert.equal(call.executor, state.executors.at(-1));
      assert.equal(call.operationStatus, cli.environment.operationStatus);
      assert.equal(call.polling, cli.environment.polling);
      assert.equal(call.artifacts, cli.environment.artifacts);
      assert.equal(call.identities, cli.environment.identities);
      assert.equal(call.redact, redact);
      assert.equal(call.sleep, sleep);
      assert.deepEqual(call.context, { ...context, tenant_id: context.tenant_id.toLowerCase() });
      assert.ok(Object.isFrozen(call.context));
      return "result";
    }), "result");
  }
  assert.deepEqual(state.events, Array(2).fill(["random", "make", "construct", "identity", "work", "close", "remove"]).flat());
  assert.notEqual(state.executors[0], state.executors[1]);
  assert.deepEqual(state.inputs, [
    { corpus, credentials, uncertain_root: "/journal", downloads_root: "/downloads/_raw/1", files_root: "/files", fetch, sleep },
    { corpus, credentials, uncertain_root: "/journal", downloads_root: "/downloads/_raw/2", fetch, sleep },
  ]);
});

test("sessions retain absent optional executor inputs and the default operation sleep", async () => {
  const cli = await runtime(undefined, false);
  await withCall(cli.environment, undefined, async (call) => assert.equal(call.sleep, core.defaultSleep));
  assert.deepEqual(state.inputs, [{ corpus, credentials, downloads_root: "/downloads/_raw/1" }]);
});

test("session failure paths retain cleanup ordering and error precedence", async (t) => {
  const paths = {
    make: ["random", "make"],
    construct: ["random", "make", "construct"],
    identity: ["random", "make", "construct", "identity", "close", "remove"],
    invalid: ["random", "make", "construct", "identity", "close", "remove"],
    work: ["random", "make", "construct", "identity", "work", "close", "remove"],
    close: ["random", "make", "construct", "identity", "work", "close"],
    remove: ["random", "make", "construct", "identity", "work", "close", "remove"],
    closed: ["random", "make", "construct", "close", "remove"],
  };
  for (const [failure, events] of Object.entries(paths)) await t.test(failure, async () => {
    const cli = await runtime(failure);
    if (failure === "closed") await cli.close();
    const workError = failure === "work" ? state.error : new Error("work failed before cleanup");
    await assert.rejects(withCall(cli.environment, undefined, async () => {
      state.events.push("work");
      throw workError;
    }), (error) => failure === "invalid" ? error.code === errors.identity_invalid.code
      : failure === "closed" ? error.code === errors.closed.code : error === state.error);
    assert.deepEqual(state.events, events);
  });
});

test("withCall accepts an operation session without concrete assembly ingredients", async () => {
  const session = { executor: {}, context, sleep };
  const identities = new Map();
  const artifacts = { bytes: async () => undefined, body: async () => undefined };
  const operationStatus = { classify: () => "unknown" };
  const polling = { delay: () => 123 };
  const environment = { operationStatus, polling, artifacts, identities, redact, sessions: { async withSession(filesRoot, work) {
    assert.equal(filesRoot, "/files");
    return work(session);
  } } };
  await withCall(environment, "/files", async (call) => {
    assert.deepEqual(call, { ...session, operationStatus, polling, artifacts, identities, redact });
  });
});


test("runtime environment retains its public assembly fields and optional field omission", async () => {
  const cli = await runtime();
  assert.equal(cli.environment.corpus, corpus);
  assert.equal(cli.environment.credentials, credentials);
  assert.equal(cli.environment.redact, redact);
  assert.equal(cli.environment.fetch, fetch);
  assert.equal(cli.environment.sleep, sleep);
  assert.equal(cli.environment.uncertain_root, "/journal");
  const context = await cli.environment.invocation();
  assert.deepEqual(context, { tenant_id: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", account_id: "account" });
  assert.ok(Object.isFrozen(context));
  assert.deepEqual(state.events, ["identity"]);
  await cli.close();
  await assert.rejects(cli.environment.invocation(), { code: errors.closed.code });
  assert.deepEqual(state.events, ["identity"]);
  const defaults = await runtime(undefined, false);
  for (const field of ["uncertain_root", "fetch", "sleep"]) assert.equal(Object.hasOwn(defaults.environment, field), false);
});

test("public invocation retains validation and identity acquisition failures without allocating a session", async () => {
  const invalid = await runtime("invalid");
  await assert.rejects(invalid.environment.invocation(), { code: errors.identity_invalid.code });
  assert.deepEqual(state.events, ["identity"]);
  const rejected = await runtime("identity");
  await assert.rejects(rejected.environment.invocation(), (error) => error === state.error);
  assert.deepEqual(state.events, ["identity"]);
});


test("runtime status classification retains raw equality, precedence and unknown values", async () => {
  const cli = await runtime();
  const policy = longRunning;
  assert.equal(cli.environment.operationStatus.status.id, policy.status.id);
  assert.equal(cli.environment.operationStatus.result.id, policy.result.id);
  const original = structuredClone(policy);
  const originalDelay = executorSettings.lifecycle.default_delay_ms;
  try {
    Object.assign(policy, { state_path: "raw", pending_values: ["overlap", "pending"], failed_values: ["overlap", "failed", "terminal"], succeeded_values: ["overlap", "terminal", "succeeded"] });
    for (const [raw, expected] of [["overlap", "pending"], ["terminal", "failed"], ["pending", "pending"], ["failed", "failed"], ["succeeded", "succeeded"], ["Succeeded", "unknown"], [0, "unknown"], [null, "unknown"], [undefined, "unknown"], [{ toString: () => "pending" }, "unknown"]]) {
      assert.equal(cli.environment.operationStatus.classify({ raw }), expected);
    }
    for (const body of [null, undefined, [], "pending", { status: "pending" }]) assert.equal(cli.environment.operationStatus.classify(body), "unknown");
    assert.equal(cli.environment.polling.delay(), originalDelay);
    executorSettings.lifecycle.default_delay_ms = 123;
    assert.equal(cli.environment.polling.delay(), 123);
  } finally {
    Object.assign(policy, original);
    executorSettings.lifecycle.default_delay_ms = originalDelay;
  }
});


test("close accounts for an inline session through executor cleanup and retains its rejection", async () => {
  const cli = await runtime("work");
  const entered = Promise.withResolvers();
  const finish = Promise.withResolvers();
  const cleanup = Promise.withResolvers();
  state.closeGate = cleanup.promise;
  const session = withCall(cli.environment, undefined, async () => {
    entered.resolve();
    await finish.promise;
    throw state.error;
  });
  const rejected = assert.rejects(session, (error) => error === state.error);
  await entered.promise;
  let closed = false;
  const closing = cli.close().then(() => { closed = true; });
  await setImmediate();
  assert.equal(closed, false);
  finish.resolve();
  await setImmediate();
  assert.equal(state.events.at(-1), "close");
  assert.equal(closed, false);
  cleanup.resolve();
  await rejected;
  await closing;
  assert.equal(state.events.at(-1), "remove");
  await cli.close();
});
