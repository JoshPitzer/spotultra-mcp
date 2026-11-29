import { ended } from "./codes.js";
import { refuse } from "./run-errors.js";
import type { InvocationContext, JsonObject, JsonValue } from "@spotultra/server-core";
import { repeatsPerRecord, roles } from "../planning/index.js";
import { runsConfig } from "./config.js";
import { expiresAt, type RunDisk, type RunRecord, type SavedRun } from "./disk.js";
import { replay, type Replayed } from "./replay.js";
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

export function createRunPersistence(deps: RunnerDependencies, now: () => number, sleep: NonNullable<RunnerDependencies["sleep"]>, { plan, fresh }: ReturnType<typeof createRunFactory>) {
  const loading = new Map<string, Promise<RunState | undefined>>();
  async function held(id: string, owner: string, context: InvocationContext): Promise<RunState | undefined> {
    const found = deps.store.run(id, owner);
    if (found !== undefined || deps.disk === undefined) return found;
    const key = JSON.stringify([owner, id]);
    const pending = loading.get(key) ?? load(deps.disk, id, owner, context).finally(() => loading.delete(key));
    loading.set(key, pending);
    return pending;
  }
  async function startedRun(owner: string, startToken: string, context: InvocationContext): Promise<RunState | undefined> {
    const id = deps.store.started(owner, startToken) ?? (await deps.disk?.records() ?? []).find((record) => record.owner === owner && record.start_token === startToken)?.run_id;
    return id === undefined ? undefined : held(id, owner, context);
  }
  async function load(disk: RunDisk, id: string, owner: string, context: InvocationContext): Promise<RunState | undefined> {
    const saved = await disk.load(id);
    if (saved === undefined || saved.record.owner !== owner) return undefined;
    const { record } = saved;
    const expires = expiresAt(record, now());
    if (expires <= now()) {
      await disk.remove(id);
      return undefined;
    }
    if (!await disk.hold(id)) refuse(errors.run_held_elsewhere);
    try {
      const current = await disk.load(id);
      if (current === undefined) {
        await disk.release(id);
        return undefined;
      }
      return await rebuild(current, id, owner, context, expires);
    }
    catch (error) {
      await disk.release(id);
      throw error;
    }
  }
  async function rebuild(saved: SavedRun, id: string, owner: string, context: InvocationContext, expires: number): Promise<RunState> {
    const { record } = saved;
    for (const [key, token] of Object.entries(saved.tokens)) deps.store.keep(key, token, owner);
    const computed = await plan({ [requestNames.goal]: record.goal, [requestNames.answers]: record.answers as JsonValue });
    const run = fresh(id, owner, record.start_token, computed, record.projection);
    for (const [key, token] of Object.entries(saved.tokens)) run.tokens.set(key, token);
    for (const entry of saved.reads) run.reads.set(entry.key, entry.read);
    if (record.stopped_at !== undefined) run.stopped_at = record.stopped_at;
    if (record.on_failure !== undefined) run.on_failure = record.on_failure;
    if (record.failure_base !== undefined) run.failure_base = record.failure_base;
    const replayed = replay(saved.lines);
    run.sent = replayed.sent;
    if (computed.plan.plan_sha256 !== record.plan_sha256) {
      run.status = statuses.stopped;
      run.stop = { reason: errors.plan_changed.code, detail: errors.plan_changed.message };
      deps.store.adopt(run, expires);
      await persist(run);
      return run;
    }
    for (const kept of record.picks ?? []) {
      const step = run.plan.steps.find((candidate) => candidate.role === roles.lookup && candidate.serves === kept.ref);
      const token = run.tokens.get(kept.token);
      if (step === undefined || token === undefined) continue;
      run.selections.set(step.key, chosen(token));
      run.chosen.push({ ref: kept.ref, said: kept.said, name: token.name });
      run.picks.push(kept);
    }
    run.busy = true;
    let restored: Restored;
    const execution = new Execution(deps, run, context, new AbortController().signal, now, sleep);
    try { restored = await execution.restore(replayed); }
    finally { run.busy = false; }
    settleLoaded(run, record, replayed, restored);
    if (run.sent && run.status === statuses.needs_answer) run.questions = await Promise.all(run.questions.map((question) => execution.restoreChoices(question)));
    deps.store.adopt(run, expires);
    await persist(run);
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
  function snapshot(run: RunState): RunRecord {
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
      ...(run.failure_base === undefined ? {} : { failure_base: run.failure_base }),
    };
  }
  async function persist(run: RunState): Promise<void> {
    await deps.disk?.record(run.id, () => snapshot(run));
  }
  return { held, startedRun, persist };
}
