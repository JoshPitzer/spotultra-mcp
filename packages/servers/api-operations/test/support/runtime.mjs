import { AsyncLocalStorage } from "node:async_hooks";
import { WorkRegistry } from "@spotultra/server-core";
import { installFetch, installWait } from "../../../../../test/support/process.mjs";
import { createApiOperationsRuntime as assembleRuntime } from "../../dist/src/runtime.js";
import { createRunner as assembleRunner } from "../../dist/src/runs/index.js";

const calls = new AsyncLocalStorage();
const { add } = WorkRegistry.prototype;
WorkRegistry.prototype.add = function (...args) {
  calls.getStore()?.add(this);
  return add.apply(this, args);
};

const noNetwork = async () => { throw new Error("no network in this test"); };
const noAcceptedReads = Object.freeze({ readOnPath: () => undefined, readOfRecord: () => undefined, readAt: () => undefined });

export function operable(runner) {
  const registries = new Set();
  const handleWithInvocation = (...args) => calls.run(registries, () => runner.handleWithInvocation(...args));
  return Object.freeze({
    ...runner,
    handleWithInvocation,
    handle: (request, context, signal) => handleWithInvocation(request, async () => context, signal),
    async idle() { await Promise.all([...registries].map((registry) => registry.idle())); },
  });
}

export function createRunner({ now = Date.now, acceptedReads = noAcceptedReads, ...deps }) {
  const systemNow = Date.now;
  Date.now = now;
  try { return operable(assembleRunner({ acceptedReads, ...deps })); }
  finally { Date.now = systemNow; }
}

export async function createApiOperationsRuntime({ fetch = noNetwork, sleep, wait, wait_limit, ...input }) {
  let settling = false;
  installFetch(fetch);
  installWait(sleep === undefined && wait === undefined ? undefined : (milliseconds, value, options) => {
    const chosen = settling ? wait : sleep;
    settling = false;
    return chosen === undefined ? new Promise((resolve) => setTimeout(resolve, milliseconds, value)) : chosen(milliseconds, options?.signal);
  });
  const runtime = await assembleRuntime({ ...input, wait_limit: () => { settling = true; return wait_limit?.(); } });
  return Object.freeze({ ...runtime, runner: operable(runtime.runner) });
}

export function withNote(runtime, note) {
  const entry = (id) => {
    const { note: _own, ...rest } = runtime.catalog.entry(id);
    return { ...rest, ...(note === undefined ? {} : { note }) };
  };
  return { ...runtime, catalog: { ...runtime.catalog, entry } };
}
