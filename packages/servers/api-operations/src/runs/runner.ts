import { updateRecordProgress } from "./progress.js";
import { ended } from "./codes.js";
import { Cancelled, Closing, refuse } from "./run-errors.js";
import { ApiOperationsError, WorkRegistry, defaultSleep, executionConfig, ownerKey, type InvocationContext, type JsonObject } from "@spotultra/server-core";
import { repeatsPerRecord, type Answer } from "../planning/index.js";
import { runsConfig } from "./config.js";
import type { Confirmation, RunState } from "./types.js";
import { goalResults, runView } from "./view.js";
import { planningConfig } from "../planning/config.js";
import type { RunnerDependencies, Runner } from "./runner-types.js";
import { clearStage, clearFileStage } from "./review.js";
import { Execution } from "./execution.js";
import { createRunFactory } from "./run-creation.js";
import { createRunPersistence } from "./persistence.js";
import { createStartRequestHandler } from "./start-request.js";
import { createExistingRunHandler } from "./existing-run-request.js";

const { codes, errors, limits, texts } = runsConfig;
const statuses = codes.statuses;
const outcomes = codes.outcomes;
const phases = codes.phases;
const invoked = executionConfig.invoke.statuses;
const toolArguments = planningConfig.arguments;
const running = limits.running_status;
const followed = invoked.in_progress;

export type { Runner, RunnerDependencies } from "./runner-types.js";

export function createRunner(deps: RunnerDependencies): Runner {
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
    run.busy = false;
    run.stopped_at = now();
    deps.store.stopped(run.id);
  }
  async function advance(run: RunState, context: InvocationContext, signal: AbortSignal): Promise<JsonObject> {
    if (run.busy) refuse(errors.run_busy);
    run.busy = true;
    try {
      await persist(run);
      await new Execution(deps, run, context, signal, now, sleep).advance();
    } finally { stopped(run); }
    await persist(run);
    return statusView(run);
  }
  const working = new WorkRegistry();
  const activeCalls = new Map<string, number>();
  function trimIdle(): void {
    if (deps.disk) deps.store.trim((run) => !activeCalls.has(run.id) && !working.holds(run.id) && canUnload(run), unload);
  }
  async function duringCall(work: (pin: (id: string) => void) => Promise<JsonObject>): Promise<JsonObject> {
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
      trimIdle();
    }
  }
  const refreshing = new Map<string, { original: Confirmation; done: Promise<RunState>; withdrawn?: true }>();
  function view(run: RunState, held = false): JsonObject {
    const shown = statusView(run);
    if (!working.holds(run.id) && run.status !== running) return shown;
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
    run.status = statuses.paused;
    run.stop = { reason, detail: texts.work_failed + detail };
  }
  function begin(run: RunState, context: InvocationContext): void {
    run.busy = true;
    run.status = running;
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
      renewed.previousApproval = { evidence: original.evidence, digest: original.digest, ...(original.skip_digest ? { skip_digest: original.skip_digest } : {}) };
      try {
        await proceed(renewed, context, signal);
        await working.done(renewed.id);
      } finally { delete renewed.previousApproval; }
    }
    return renewed;
  }
  function endCancelled(run: RunState): void {
    for (const write of run.confirmation?.writes ?? []) deps.invoker.release(write.composed);
    delete run.confirmation;
    for (const write of run.confirmed.values()) deps.invoker.release(write.composed);
    run.confirmed.clear();
    for (const item of [...run.once === undefined ? [] : [run.once], ...run.items ?? []]) {
      for (const result of item.steps.values()) {
        if (result.outcome === outcomes.awaiting_confirmation || result.outcome === outcomes.not_sent && result.note === texts.not_sent) { result.outcome = outcomes.not_sent; result.note = texts.not_sent_cancelled; }
      }
    }
    if (run.fileRun !== undefined) clearFileStage(run.fileRun);
    if (run.recordRun !== undefined) clearStage(run.recordRun);
    delete run.nestedSelection;
    delete run.childMatches;
    delete run.recordConditions;
    delete run.offsetReads;
    delete run.in_flight;
    run.questions = [];
    run.status = statuses.stopped;
    run.stop = { reason: limits.cancelled_reason, detail: texts.cancelled };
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
  return Object.freeze({
    handle: (request: JsonObject, context: InvocationContext, signal: AbortSignal): Promise<JsonObject> => duringCall((pin) => {
      try {
        const owner = ownerKey(context);
        const runId = request[toolArguments.run_id];
        return typeof runId !== "string"
          ? startRequest(request, owner, context, signal, pin)
          : existingRunRequest(request, runId, owner, context, signal, pin);
      } catch (error) { return Promise.reject(error); }
    }),
    idle: () => working.idle(),
    close: () => {
      working.abortAll(new Closing());
      void working.idle().then(() => deps.disk?.releaseAll()).catch(() => undefined);
    },
  });
}

export type { Answer };
