import { updateRecordProgress } from "./progress.js";
import { progressPlace } from "./run-facts.js";
import { ended } from "./codes.js";
import { refuse } from "./run-errors.js";
import type { InvocationContext, JsonObject, JsonValue, Sleep } from "@spotultra/server-core";
import { repeatsPerRecord, requestAnswers, roles, type Answer } from "../planning/index.js";
import { runsConfig } from "./config.js";
import { expiresAt, type ProgressLine, type RunDisk, type RunRecord, type SavedRun } from "./disk.js";
import { replay, replayKey, type Replayed } from "./replay.js";
import type { RunState } from "./types.js";
import { runView } from "./view.js";
import { planningConfig } from "../planning/config.js";
import type { RunnerDependencies } from "./runner-types.js";
import { chosen } from "./tokens.js";
import { Execution, type Restored } from "./execution.js";
import type { createRunFactory } from "./run-creation.js";

const { codes, errors, limits, texts } = runsConfig;
const statuses = codes.statuses;
const requestNames = planningConfig.answers.request;
const running = limits.running_status;

export function createRunPersistence(deps: RunnerDependencies, now: () => number, sleep: Sleep, { plan, fresh }: ReturnType<typeof createRunFactory>) {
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
      return await rebuild(current.record, current.tokens, current.reads, replay(current.lines), context);
    }
    catch (error) {
      await disk.release(id);
      throw error;
    }
  }
  async function rebuild(record: RunRecord, tokens: SavedRun["tokens"], reads: SavedRun["reads"], replayed: Replayed, context: InvocationContext, signal = new AbortController().signal): Promise<RunState> {
    const { run_id: id, owner } = record;
    const computed = await plan({ [requestNames.goal]: record.goal, [requestNames.answers]: requestAnswers(record.answers as unknown as Readonly<Record<string, Answer>>) });
    const run = fresh(id, owner, record.start_token, computed, record.projection);
    for (const [key, token] of Object.entries(tokens)) run.tokens.set(key, token);
    if (record.status === statuses.needs_confirmation) run.recheckTargets = true;
    else for (const entry of reads) run.reads.set(entry.key, entry.read);
    if (record.stopped_at !== undefined || ended.includes(record.status)) run.stopped_at = record.stopped_at ?? record.written_at;
    if (record.on_failure !== undefined) run.on_failure = record.on_failure;
    run.sent = replayed.sent;
    if (computed.plan.plan_sha256 !== record.plan_sha256) {
      run.status = statuses.stopped;
      run.stop = { reason: errors.plan_changed.code, detail: errors.plan_changed.message };
      return adoptRestored(run, record);
    }
    for (const kept of record.picks ?? []) {
      const step = run.plan.steps.find((candidate) => candidate.role === roles.lookup && candidate.serves === kept.ref);
      const token = run.tokens.get(kept.token) ?? deps.store.resolve(kept.token, owner);
      if (!step) continue;
      run.picks.push(kept);
      if (!token) continue;
      if (!run.recheckTargets && step.repeat === undefined) run.selections.set(step.key, chosen(token));
      run.chosen.push({ ref: kept.ref, name: token.name });
    }
    run.busy = true;
    let restored: Restored;
    const progress = run.recheckTargets && !replayed.sent ? replay([]) : replayed;
    const execution = new Execution(deps, run, context, signal, now, sleep);
    try { restored = await execution.restore(progress); }
    finally { run.busy = false; }
    settleLoaded(run, record, replayed, restored);
    if (run.sent && run.status === statuses.needs_answer) run.questions = await Promise.all(run.questions.map((question) => execution.restoreChoices(question)));
    return adoptRestored(run, record);
  }
  async function adoptRestored(run: RunState, record: RunRecord): Promise<RunState> {
    if (ended.includes(run.status) && run.status !== record.status) run.stopped_at = now();
    await persist(run);
    deps.store.adopt(run, expiresAt({ status: run.status, stopped_at: run.stopped_at ?? record.written_at, written_at: record.written_at }, deps.store.finishedTtlMs));
    return run;
  }
  function settleLoaded(run: RunState, record: RunRecord, replayed: Replayed, restored: Restored): void {
    const stop = record.stop as unknown as RunState["stop"];
    if (ended.includes(record.status)) {
      run.status = record.status as RunState["status"];
      if (stop !== undefined) run.stop = stop;
    } else if (replayed.unsettled.length || replayed.uncertain) {
      run.status = statuses.stopped;
      run.stop = { reason: limits.uncertain_reason, detail: texts.uncertain_restart };
    } else if (restored.status !== undefined && restored.stop !== undefined) {
      run.status = restored.status;
      run.stop = restored.stop;
    } else if (!restored.restored) {
      if (!replayed.sent) return;
      run.status = statuses.stopped;
      run.stop = { reason: limits.records_changed_reason, detail: texts.records_changed };
    }
    else if (record.status === running) run.status = running;
    else if (record.status === statuses.needs_confirmation) {
      if (repeatsPerRecord(run.plan)) run.status = running;
      else {
        run.status = statuses.paused;
        run.stop = { reason: limits.restarted_reason, detail: texts.restarted_confirmation };
      }
    } else {
      run.status = record.status as RunState["status"];
      if (stop !== undefined) run.stop = stop;
      if (record.status === statuses.needs_answer && !run.questions.length) run.questions = (record.questions ?? []) as unknown as RunState["questions"];
    }
  }
  async function renewReview(run: RunState, context: InvocationContext, signal: AbortSignal): Promise<RunState> {
    const record = snapshot(run);
    run.busy = true;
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
      const renewed = await rebuild(record, Object.fromEntries(run.tokens), [], { results, unsettled: [], uncertain: false, sent: run.sent }, context, signal);
      for (const write of run.confirmation?.writes ?? []) deps.invoker.release(write.composed);
      return renewed;
    } finally { run.busy = false; }
  }
  function snapshot(run: RunState): RunRecord {
    updateRecordProgress(run);
    const shown = runView(run, deps, now());
    return {
      run_id: run.id, owner: run.owner, ...(run.start_token === undefined ? {} : { start_token: run.start_token }),
      goal: run.request.goal as unknown as JsonValue, answers: run.request.answers as unknown as JsonValue, projection: run.projection as JsonObject,
      plan_sha256: run.plan.plan_sha256, status: run.busy && repeatsPerRecord(run.plan) ? running : run.status, written_at: now(),
      ...(run.stopped_at === undefined ? {} : { stopped_at: run.stopped_at }),
      ...(run.stop === undefined ? {} : { stop: run.stop as unknown as JsonObject }),
      ...(shown.questions === undefined ? {} : { questions: run.questions as unknown as JsonValue }),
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
