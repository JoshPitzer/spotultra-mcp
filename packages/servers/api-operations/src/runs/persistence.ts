import { RunLifecycle } from "./lifecycle.js";
import { updateRecordProgress } from "./progress.js";
import { progressPlace } from "./run-facts.js";
import { ended } from "./codes.js";
import { refuse } from "./run-errors.js";
import type { InvocationContext, JsonObject, JsonValue, Sleep } from "@spotultra/server-core";
import { repeatsPerRecord } from "../planning/index.js";
import { runsConfig } from "./config.js";
import { expiresAt } from "./lifetime.js";
import type { ProgressLine, RunDisk, RunRecord } from "./persistence-contracts.js";
import { replay, replayKey } from "./replay.js";
import type { RunState } from "./types.js";
import { runProjection } from "./projection.js";
import "../planning/config.js";
import type { RunnerDependencies } from "./runner-types.js";
import "./tokens.js";
import "./execution.js";
import type { createRunFactory } from "./run-creation.js";
import { createRunRestoration } from "./restoration.js";

const { codes, errors, limits } = runsConfig;
const statuses = codes.statuses;
const running = limits.running_status;

export function createRunPersistence(deps: RunnerDependencies, now: () => number, sleep: Sleep, factory: ReturnType<typeof createRunFactory>) {
  const restore = createRunRestoration(deps, now, sleep, factory, adoptRestored);
  const checkpoints = new WeakMap<RunState, { ready: boolean }>();
  const loading = new Map<string, Promise<RunState | undefined>>();
  async function held(id: string, owner: string, context: InvocationContext): Promise<RunState | undefined> {
    const found = deps.store.run(id, owner);
    if (found !== undefined || deps.disk === undefined) return found;
    const key = JSON.stringify([owner, id]);
    const pending = loading.get(key) ?? load(deps.disk, id, owner, context).finally(() => loading.delete(key));
    loading.set(key, pending);
    return pending;
  }
  async function startedRun(owner: string, startToken: string, context: InvocationContext, pin: (id: string) => void): Promise<RunState | undefined> {
    const known = deps.store.started(owner, startToken);
    if (known !== undefined) {
      pin(known);
      const run = await held(known, owner, context);
      if (run) return run;
      deps.store.forgetUnloaded(known, owner);
    }
    const record = (await deps.disk?.records() ?? []).find((entry) =>
      entry.owner === owner && entry.start_token === startToken && entry.run_id !== known && expiresAt(entry, deps.store.finishedTtlMs) > now()
    );
    if (!record) return undefined;
    pin(record.run_id);
    return held(record.run_id, owner, context);
  }
  async function load(disk: RunDisk, id: string, owner: string, context: InvocationContext): Promise<RunState | undefined> {
    const saved = await disk.load(id);
    if (saved === undefined || saved.record.owner !== owner) return undefined;
    if (!await disk.hold(id)) refuse(errors.run_held_elsewhere);
    try {
      const current = await disk.load(id);
      if (current === undefined) {
        await disk.release(id);
        return undefined;
      }
      if (current.record.owner !== owner || expiresAt(current.record, deps.store.finishedTtlMs) <= now()) {
        if (current.record.owner === owner) await disk.remove(id, now());
        await disk.release(id);
        return undefined;
      }
      for (const [key, token] of Object.entries(current.tokens)) deps.store.keep(key, token, owner);
      return await restore(current.record, current.tokens, current.reads, replay(current.lines), context);
    }
    catch (error) {
      await disk.release(id);
      throw error;
    }
  }
  async function adoptRestored(run: RunState, record: RunRecord): Promise<RunState> {
    if (ended.includes(run.status) && run.status !== record.status) run.stopped_at = now();
    await persist(run);
    deps.store.adopt(run, expiresAt({ status: run.status, stopped_at: run.stopped_at ?? record.written_at, written_at: record.written_at }, deps.store.finishedTtlMs));
    return run;
  }
  async function renewReview(run: RunState, context: InvocationContext, signal: AbortSignal): Promise<RunState> {
    const record = snapshot(run);
    new RunLifecycle(run).busy(true);
    try {
      const results = new Map<string, ProgressLine>();
      for (const item of [...run.once === undefined ? [] : [run.once], ...run.items ?? []]) {
        for (const [step, result] of item.steps) {
          if (result.outcome === codes.outcomes.awaiting_confirmation || result.outcome === codes.outcomes.not_sent || result.outcome === codes.outcomes.withheld) continue;
          const once = item === run.once;
          results.set(replayKey(once, item.index, step), {
            event: runsConfig.disk.events.settled, ...progressPlace(run, item, step), result,
          });
        }
      }
      const renewed = await restore(record, Object.fromEntries(run.tokens), [], { results, unsettled: [], uncertain: false, sent: run.sent }, context, signal);
      for (const write of run.confirmation?.writes ?? []) deps.invoker.release(write.composed);
      return renewed;
    } finally { new RunLifecycle(run).busy(false); }
  }
  function snapshot(run: RunState): RunRecord {
    updateRecordProgress(run);
    const shown = runProjection(run);
    return {
      run_id: run.id, owner: run.owner, ...(run.start_token === undefined ? {} : { start_token: run.start_token }),
      goal: run.request.goal as unknown as JsonValue, answers: run.request.answers as unknown as JsonValue, projection: run.projection as JsonObject,
      plan_sha256: run.plan.plan_sha256, status: run.busy && repeatsPerRecord(run.plan) ? running : run.status, written_at: now(),
      ...(run.stopped_at === undefined ? {} : { stopped_at: run.stopped_at }),
      ...(run.stop === undefined ? {} : { stop: run.stop as unknown as JsonObject }),
      ...(!shown.questions ? {} : { questions: run.questions as unknown as JsonValue }),
      ...(shown.result === undefined ? {} : { result: shown.result }),
      ...(run.picks.length ? { picks: [...run.picks] } : {}),
      ...(run.on_failure === undefined ? {} : { on_failure: run.on_failure }),
    };
  }
  async function persist(run: RunState): Promise<void> {
    if (!deps.disk) return;
    const checkpoint = { ready: false };
    checkpoints.set(run, checkpoint);
    let idleSnapshot = false;
    await deps.disk.record(run.id, () => {
      idleSnapshot = !run.busy && run.status !== running;
      return snapshot(run);
    });
    checkpoint.ready = idleSnapshot;
  }
  function canUnload(run: RunState): boolean {
    if (!checkpoints.get(run)?.ready || run.busy || run.in_flight || run.confirmed.size) return false;
    return ended.includes(run.status) || !run.sent && (run.status === statuses.needs_confirmation || run.status === statuses.needs_answer);
  }
  function unload(run: RunState): void {
    for (const write of run.confirmation?.writes ?? []) deps.invoker.release(write.composed);
    void deps.disk?.release(run.id).catch(() => undefined);
  }
  return { held, startedRun, persist, renewReview, canUnload, unload };
}
