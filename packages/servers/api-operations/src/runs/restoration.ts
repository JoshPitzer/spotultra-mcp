import { RunLifecycle } from "./lifecycle.js";
import type { InvocationContext, Sleep } from "@spotultra/server-core";
import { requestAnswers, roles, type Answer } from "../planning/index.js";
import { planningConfig } from "../planning/config.js";
import { runsConfig } from "./config.js";
import { ended } from "./codes.js";
import type { RunRecord, SavedRun } from "./persistence-contracts.js";
import { Execution, type Restored } from "./execution.js";
import { replay, type Replayed } from "./replay.js";
import type { createRunFactory } from "./run-creation.js";
import type { RunnerDependencies } from "./runner-types.js";
import { chosen } from "./tokens.js";
import type { RunState } from "./types.js";

const { codes, errors } = runsConfig;
const statuses = codes.statuses;
const requestNames = planningConfig.answers.request;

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
    new RunLifecycle(run).busy(true);
    let restored: Restored;
    const progress = run.recheckTargets && !replayed.sent ? replay([]) : replayed;
    const execution = new Execution(deps, run, context, signal, now, sleep);
    try { restored = await execution.restore(progress); }
    finally { new RunLifecycle(run).busy(false); }
    new RunLifecycle(run).settleLoaded(record, replayed, restored);
    if (run.sent && run.status === statuses.needs_answer) new RunLifecycle(run).questions(await Promise.all(run.questions.map((question) => execution.restoreChoices(question))));
    return adoptRestored(run, record);
  }

  return restore;
}
