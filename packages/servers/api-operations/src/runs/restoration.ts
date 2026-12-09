import type { InvocationContext, Sleep } from "@spotultra/server-core";
import { repeatsPerRecord, requestAnswers, roles, type Answer } from "../planning/index.js";
import { planningConfig } from "../planning/config.js";
import { runsConfig } from "./config.js";
import { ended } from "./codes.js";
import type { RunRecord, SavedRun } from "./disk.js";
import { Execution, type Restored } from "./execution.js";
import { replay, type Replayed } from "./replay.js";
import type { createRunFactory } from "./run-creation.js";
import type { RunnerDependencies } from "./runner-types.js";
import { chosen } from "./tokens.js";
import type { RunState } from "./types.js";

const { codes, errors, limits, texts } = runsConfig;
const statuses = codes.statuses;
const requestNames = planningConfig.answers.request;
const running = limits.running_status;

export function createRunRestoration(deps: RunnerDependencies, now: () => number, sleep: Sleep, { plan, fresh }: ReturnType<typeof createRunFactory>, adoptRestored: (run: RunState, record: RunRecord) => Promise<RunState>) {
  async function restore(record: RunRecord, tokens: SavedRun["tokens"], reads: SavedRun["reads"], replayed: Replayed, context: InvocationContext, signal = new AbortController().signal): Promise<RunState> {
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
  return restore;
}
