import { runtimeClosed } from "../protocol/lifecycle.js";
import { runRequestMembers } from "../protocol/runs.js";
import { repeatsPerRecord } from "../planning/execution-contract.js";
import { RunLifecycle } from "./lifecycle.js";
import { updateRecordProgress } from "./progress.js";
import { ended } from "./codes.js";
import { Cancelled, Closing, refuse } from "./run-errors.js";
import { ApiOperationsError, WorkRegistry, defaultSleep, executionConfig, ownerKey, type InvocationContext, type JsonObject } from "@spotultra/server-core";
import { runsConfig } from "./config.js";
import type { Confirmation, RunState } from "./types.js";
import { goalResults, runView, runningView } from "./view.js";
import type { RunnerDependencies, OwnedRunner } from "./runner-types.js";
import { Execution } from "./execution.js";
import { createRunFactory } from "./run-creation.js";
import { createRunPersistence } from "./persistence.js";
import { createStartRequestHandler } from "./start-request.js";
import { createExistingRunHandler } from "./existing-run-request.js";

const { codes, errors, limits, texts } = runsConfig;
const statuses = codes.statuses;
const invoked = executionConfig.invoke.statuses;
const toolArguments = runRequestMembers;
const running = limits.running_status;
const followed = invoked.in_progress;

export type { Runner, OwnedRunner, RunnerDependencies } from "./runner-types.js";

export function createRunner(deps: RunnerDependencies): OwnedRunner {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? defaultSleep;
  const wait = deps.wait ?? defaultSleep;
  const factory = createRunFactory(deps);
  const { plan, fresh } = factory;
  const { held, startedRun, persist, renewReview, canUnload, unload } = createRunPersistence(deps, now, sleep, factory);

  function statusView(run: RunState, read?: unknown): JsonObject {
    if (read === undefined) updateRecordProgress(run);
    return runView(run, deps, now(), read);
  }

  function stopped(run: RunState): void {
    new RunLifecycle(run).stopped(now);
    deps.store.stopped(run.id);
  }
  async function advance(run: RunState, context: InvocationContext, signal: AbortSignal): Promise<JsonObject> {
    if (run.busy) refuse(errors.run_busy);
    new RunLifecycle(run).busy(true);
    try {
      await persist(run);
      await new Execution(deps, run, context, signal, now, sleep).advance();
    } finally { stopped(run); }
    await persist(run);
    return statusView(run);
  }
  const working = new WorkRegistry();
  const activeCalls = new Map<string, number>();
  const calls = new Set<Promise<void>>();
  let closing: Promise<void> | undefined;
  let closed = false;
  let abortRequested = false;
  let invocationClosed = false;
  function trimIdle(): void {
    if (deps.disk) deps.store.trim((run) => !activeCalls.has(run.id) && !working.holds(run.id) && canUnload(run), unload);
  }
  async function duringCall(work: (pin: (id: string) => void) => Promise<JsonObject>): Promise<JsonObject> {
    if (closing !== undefined) refuse(runtimeClosed);
    const call = Promise.withResolvers<void>();
    calls.add(call.promise);
    const pinned = new Set<string>();
    const pin = (id: string): void => {
      if (pinned.has(id)) return;
      pinned.add(id);
      activeCalls.set(id, (activeCalls.get(id) ?? 0) + 1);
    };
    try { return await work(pin); }
    finally {
      for (const id of pinned) {
        const remaining = activeCalls.get(id)! - 1;
        if (remaining) activeCalls.set(id, remaining);
        else activeCalls.delete(id);
      }
      try { trimIdle(); }
      finally { calls.delete(call.promise); call.resolve(); }
    }
  }
  const refreshing = new Map<string, { original: Confirmation; done: Promise<RunState>; withdrawn?: true }>();
  function view(run: RunState, held = false): JsonObject {
    if (!working.holds(run.id) && run.status !== running) return statusView(run);
    updateRecordProgress(run);
    const shown = runningView(run);
    return held ? { ...shown, status: running } : { ...shown, status: running, wait_seconds: limits.wait_seconds };
  }
  async function settle(run: RunState, signal: AbortSignal): Promise<JsonObject> {
    const done = working.done(run.id);
    if (done !== undefined) {
      const timer = new AbortController();
      try {
        await Promise.race([done, wait(deps.waitLimit?.() ?? limits.wait_max_ms, AbortSignal.any([signal, timer.signal])).catch(() => undefined)]);
      } finally {
        timer.abort();
      }
    }
    return { ...view(run, true), ...goalResults(run) };
  }
  function failedWork(run: RunState, error: unknown): void {
    const reason = error instanceof ApiOperationsError ? error.code : errors.work_failed.code;
    const detail = error instanceof ApiOperationsError ? error.message : errors.work_failed.message;
    new RunLifecycle(run).status(statuses.paused);
    new RunLifecycle(run).stop({ reason, detail: texts.work_failed + detail });
  }
  function begin(run: RunState, context: InvocationContext): void {
    new RunLifecycle(run).busy(true);
    new RunLifecycle(run).status(running);
    void working.add(run.id, async (signal) => {
      try {
        await new Execution(deps, run, context, signal, now, sleep).advance();
        while (run.status === statuses.paused && !signal.aborted && resumable(run)) {
          if (run.stop?.reason === followed) await sleep(limits.state_poll_delay_ms, signal);
          await new Execution(deps, run, context, signal, now, sleep).advance();
        }
      } catch (error) {
        if (!signal.aborted) failedWork(run, error);
      } finally {
        if (signal.reason instanceof Cancelled && (!ended.includes(run.status) || run.status === statuses.stopped)) endCancelled(run);
        stopped(run);
        if (!(signal.reason instanceof Closing)) await persist(run);
      }
    }).then(trimIdle, trimIdle);
  }
  function resumable(run: RunState): boolean {
    return run.stop?.reason === limits.paused_reason || run.stop?.reason === followed;
  }
  async function proceed(run: RunState, context: InvocationContext, signal: AbortSignal): Promise<JsonObject> {
    if (!repeatsPerRecord(run.plan)) return advance(run, context, signal);
    if (run.busy) refuse(errors.run_busy);
    begin(run, context);
    await persist(run);
    return view(run);
  }
  async function carry(run: RunState, context: InvocationContext, signal: AbortSignal): Promise<JsonObject> {
    const shown = await proceed(run, context, signal);
    return repeatsPerRecord(run.plan) ? settle(run, signal) : shown;
  }
  async function recheck(run: RunState, original: Confirmation, context: InvocationContext, signal: AbortSignal): Promise<RunState> {
    const renewed = await renewReview(run, context, signal);
    if (renewed.status === running || renewed.stop?.reason === limits.restarted_reason) {
      new RunLifecycle(renewed).previousApproval({ evidence: original.evidence, digest: original.digest, ...(original.skip_digest ? { skip_digest: original.skip_digest } : {}) });
      try {
        await proceed(renewed, context, signal);
        await working.done(renewed.id);
      } finally { new RunLifecycle(renewed).previousApproval(undefined); }
    }
    return renewed;
  }
  function endCancelled(run: RunState): void {
    new RunLifecycle(run).cancel((composed) => deps.invoker.release(composed));
  }
  async function cancel(run: RunState): Promise<JsonObject> {
    if (working.holds(run.id)) {
      await working.abort(run.id, new Cancelled());
      return view(run);
    }
    if (run.busy || ended.includes(run.status)) return view(run);
    endCancelled(run);
    stopped(run);
    await persist(run);
    return view(run);
  }
  const startRequest = createStartRequestHandler(deps, { plan, fresh, startedRun, settle, carry });
  const existingRunRequest = createExistingRunHandler(deps, { now, sleep, plan, held, persist, refreshing, statusView, view, stopped, begin, proceed, carry, settle, cancel, recheck });
  const handle = (request: JsonObject, invocation: InvocationContext | (() => Promise<InvocationContext>), signal: AbortSignal): Promise<JsonObject> => duringCall(async (pin) => {
    try {
      const context = typeof invocation === "function" ? await invocation() : invocation;
      const owner = ownerKey(context);
      const runId = request[toolArguments.run_id];
      return typeof runId !== "string"
        ? startRequest(request, owner, context, signal, pin)
        : existingRunRequest(request, runId, owner, context, signal, pin);
    } catch (error) { return Promise.reject(error); }
  });
  return Object.freeze({
    handle: (request: JsonObject, context: InvocationContext, signal: AbortSignal): Promise<JsonObject> => {
      if (closed) { closing = undefined; closed = false; abortRequested = false; }
      return handle(request, context, signal);
    },
    handleWithInvocation: async (request: JsonObject, invocation: () => Promise<InvocationContext>, signal: AbortSignal): Promise<JsonObject> => {
      if (invocationClosed) refuse(runtimeClosed);
      return handle(request, invocation, signal);
    },
    idle: () => working.idle(),
    close: (abortWorkers = true) => {
      invocationClosed = true;
      if (closing === undefined) {
        closing = (async () => {
          await Promise.all(calls);
          await working.idle().then(() => deps.disk?.releaseAll()).catch(() => undefined);
          closed = true;
        })();
      }
      if (abortWorkers && !abortRequested) {
        abortRequested = true;
        working.abortAll(new Closing());
      }
      return closing;
    },
  });
}
