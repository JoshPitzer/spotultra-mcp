import { choiceItem, choiceScope, inputOf } from "./run-facts.js";
import { ApiOperationsError, interleave, isObject, type InvocationContext, type JsonObject, type JsonValue, type Sleep } from "@spotultra/server-core";
import { bindings, requestAnswers, roles, parsePlanRequest } from "../planning/index.js";
import { planningConfig } from "../planning/config.js";
import { runsConfig } from "./config.js";
import { refuse } from "./run-errors.js";
import type { RunnerDependencies } from "./runner-types.js";
import type { Confirmation, RunState } from "./types.js";
import { chosen } from "./tokens.js";
import { clearStage, clearFileStage } from "./review.js";
import { Execution } from "./execution.js";
import type { createRunFactory } from "./run-creation.js";
import type { createRunPersistence } from "./persistence.js";

const { codes, errors, limits, texts } = runsConfig;
const statuses = codes.statuses;
const outcomes = codes.outcomes;
const phases = codes.phases;
const tokenKinds = codes.token_kinds;
const requestNames = planningConfig.answers.request;
const toolArguments = planningConfig.arguments;
const modeNames = toolArguments.modes;
const runModes: readonly string[] = [requestNames.answers, ...Object.values(modeNames)];
const running = limits.running_status;
const refSeparator = planningConfig.refs.separator;

type ExistingRunWork = Pick<ReturnType<typeof createRunFactory>, "plan"> & Pick<ReturnType<typeof createRunPersistence>, "held" | "persist"> & {
  readonly now: () => number;
  readonly sleep: Sleep;
  readonly refreshing: Map<string, { original: Confirmation; done: Promise<RunState>; withdrawn?: true }>;
  statusView(run: RunState, read?: unknown): JsonObject;
  view(run: RunState, held?: boolean): JsonObject;
  stopped(run: RunState): void;
  begin(run: RunState, context: InvocationContext): void;
  proceed(run: RunState, context: InvocationContext, signal: AbortSignal): Promise<JsonObject>;
  carry(run: RunState, context: InvocationContext, signal: AbortSignal): Promise<JsonObject>;
  settle(run: RunState, signal: AbortSignal): Promise<JsonObject>;
  cancel(run: RunState): Promise<JsonObject>;
  recheck(run: RunState, original: Confirmation, context: InvocationContext, signal: AbortSignal): Promise<RunState>;
};

export function createExistingRunHandler(deps: RunnerDependencies, { now, sleep, plan, held, persist, refreshing, statusView, view, stopped, begin, proceed, carry, settle, cancel, recheck }: ExistingRunWork) {
  async function choose(run: RunState, answers: JsonObject, context: InvocationContext, signal: AbortSignal): Promise<boolean> {
    const entries = Object.entries(parsePlanRequest({ [requestNames.goal]: run.request.goal, [requestNames.answers]: answers }).answers);
    if (run.status !== statuses.needs_answer || entries.length !== 1) refuse(errors.answers_after_writes);
    const [ref, answer] = entries[0]!;
    const question = run.questions.find((entry) => entry.ref === ref);
    const step = run.plan.steps.find((candidate) => candidate.role === roles.lookup && candidate.serves === ref);
    const binding = inputOf(run, ref)?.binding;
    const item = choiceItem(run, question);
    if (question === undefined || step?.source === undefined || binding?.kind !== bindings.select && !(step.repeat !== undefined && binding?.kind === bindings.each) || step.repeat !== undefined && item === undefined) refuse(errors.answers_after_writes);
    let key = answer.token;
    if (key !== undefined) {
      const offered = question.facts?.candidates;
      if (!Array.isArray(offered) || !offered.some((candidate) => isObject(candidate) && candidate.token === key)) refuse(errors.answers_after_writes);
    } else {
      if (answer.match === undefined && answer.id === undefined) refuse(errors.answers_after_writes);
      key = await new Execution(deps, run, context, signal, now, sleep).clarify(step, ref, answer);
      if (key === undefined) return false;
    }
    const token = run.tokens.get(key);
    if (token === undefined || token.kind !== tokenKinds.record || token.operation !== step.operation) refuse(errors.answers_after_writes);
    if (step.repeat !== undefined) {
      if (binding?.kind === bindings.select) (item!.selections ??= new Map()).set(step.key, chosen(token));
      else item!.selections?.delete(step.key);
    } else run.selections.set(step.key, chosen(token));
    run.chosen.push({ ref, name: token.name });
    run.picks.push({ ref, token: key,
      ...(step.repeat === undefined ? {} : { item: item!.index, scope: choiceScope(run, item!, step), ...(isObject(question.facts?.selection_spec) ? { selection: question.facts.selection_spec } : {}) }),
    });
    if (run.fileRun?.phase === phases.review) clearFileStage(run.fileRun);
    if (run.recordRun?.phase === phases.review) clearStage(run.recordRun);
    return true;
  }

  return async function existingRunRequest(request: JsonObject, runId: string, owner: string, context: InvocationContext, signal: AbortSignal, pin: (id: string) => void): Promise<JsonObject> {
    pin(runId);
    let run = await held(runId, owner, context);
    if (run === undefined) refuse(errors.run_unknown);
    const modes = runModes.filter((key) => request[key] !== undefined);
    if (modes.length !== 1) refuse(errors.request_invalid);
    const confirmed = request[modeNames.confirm];
    const waiting = request[modeNames.wait] !== undefined;
    const checking = request[modeNames.status] !== undefined || waiting || request[modeNames.continue] !== undefined || confirmed !== undefined;
    let refresh = refreshing.get(run.id);
    const original = refresh?.original ?? run.confirmation;
    if (confirmed !== undefined && (!original || confirmed !== original.digest && confirmed !== original.skip_digest)) refuse(errors.confirm_mismatch);
    if (!refresh && checking && !run.busy && run.status === statuses.needs_confirmation && original && original.recheckAfter <= now()) {
      const id = run.id;
      refresh = { original, done: recheck(run, original, context, signal).finally(() => refreshing.delete(id)) };
      refreshing.set(id, refresh);
    }
    if (refresh) {
      if (request[modeNames.cancel] !== undefined || request[modeNames.discard] !== undefined || request[requestNames.answers] !== undefined) refresh.withdrawn = true;
      run = await refresh.done;
      signal.throwIfAborted();
      if (confirmed !== undefined && refresh.withdrawn) refuse(errors.confirm_mismatch);
      if (checking && run.confirmation && run.confirmation.evidence !== refresh.original.evidence) {
        return { ...view(run), review_changed: texts.approval_changed };
      }
      if (checking && (confirmed === undefined || !run.confirmation)) return waiting ? settle(run, signal) : view(run);
    }
    const read = request[modeNames.read];
    if (read !== undefined) {
      if (isObject(read) && read[toolArguments.read.choices] === true) {
        const question = run.questions[0];
        const choices = question?.facts?.candidates;
        if (question !== undefined && Array.isArray(choices) && choices.length < Number(question.facts?.candidate_count)) {
          if (run.busy) refuse(errors.run_busy);
          run.busy = true;
          try {
            run.questions = [await new Execution(deps, run, context, signal, now, sleep).expandChoices(question)];
            await persist(run);
          } finally { run.busy = false; }
        }
      }
      return statusView(run, read);
    }

    if (request[modeNames.status] !== undefined || waiting) {
      if (!run.busy && run.status === statuses.paused && run.stop?.reason === limits.restarted_reason) return waiting ? carry(run, context, signal) : proceed(run, context, signal);
      if (run.status === running && !run.busy) {
        begin(run, context);
        await persist(run);
      }
      return waiting ? settle(run, signal) : view(run);
    }
    if (request[modeNames.cancel] !== undefined) return cancel(run);
    if (run.busy) refuse(errors.run_busy);
    const answers = request[requestNames.answers];
    if (answers !== undefined) {
      if (!isObject(answers)) refuse(run.sent ? errors.answers_after_writes : errors.request_invalid);
      if (run.sent || run.questions.some((question) => typeof question.facts?.request_item === "number")) {
        run.busy = true;
        try {
          if (!await choose(run, answers, context, signal)) {
            await persist(run);
            return statusView(run);
          }
        } finally { run.busy = false; }
        return carry(run, context, signal);
      }
      const merged: Record<string, unknown> = { ...requestAnswers(run.request.answers), ...answers };
      run.busy = true;
      const computed = await plan({ [requestNames.goal]: run.request.goal as unknown as JsonValue, [requestNames.answers]: merged as JsonObject }).finally(() => { run.busy = false; });
      for (const item of [...run.once === undefined ? [] : [run.once], ...run.items ?? []]) {
        for (const result of item.steps.values()) if (result.continuation !== undefined) deps.invoker.release(result.continuation.composed);
      }
      if (run.stopped_at !== undefined && now() - run.stopped_at >= limits.review_recheck_ms) {
        run.reads.clear();
        run.unions.clear();
        run.ownReads.clear();
        run.lookups.clear();
        run.kinFailures.clear();
      }
      delete run.recheckTargets;
      run.request = computed.request;
      run.plan = computed.plan;
      run.selections = new Map();
      run.withheld = [];
      delete run.items;
      delete run.loadedScopes;
      delete run.once;
      for (const write of run.confirmation?.writes ?? []) deps.invoker.release(write.composed);
      delete run.confirmation;
      delete run.on_failure;
      for (const write of run.confirmed.values()) deps.invoker.release(write.composed);
      run.confirmed.clear();
      delete run.fileRun;
      delete run.recordRun;
      delete run.nestedSelection;
      delete run.childMatches;
      delete run.recordConditions;
      delete run.offsetReads;
      delete run.discarded;
      delete run.stop;
      if (!computed.plan.runnable) {
        run.status = statuses.needs_answer;
        run.questions = [...computed.plan.questions];
        stopped(run);
        await persist(run);
        return statusView(run);
      }
      return carry(run, context, signal);
    }
    if (request[modeNames.discard] !== undefined) {
      const confirmation = run.confirmation;
      if (run.status !== statuses.needs_confirmation || confirmation === undefined) throw new ApiOperationsError(errors.not_waiting.code, interleave(errors.not_waiting.parts, [run.status]));
      for (const write of confirmation.writes) deps.invoker.release(write.composed);
      delete run.confirmation;
      for (const item of [...run.once === undefined ? [] : [run.once], ...run.items ?? []]) for (const result of item.steps.values()) if (result.outcome === outcomes.awaiting_confirmation) { result.outcome = outcomes.not_sent; result.note = texts.discarded_note; }
      run.status = statuses.stopped;
      run.discarded = confirmation.reviewed?.length ?? confirmation.writes.length;
      if (run.fileRun !== undefined) clearFileStage(run.fileRun);
      if (run.recordRun !== undefined) clearStage(run.recordRun);
      stopped(run);
      run.stop = { reason: limits.discarded_reason, detail: run.sent ? texts.discarded_after_writes : texts.discarded };
      await persist(run);
      return statusView(run);
    }
    if (confirmed !== undefined) {
      const confirmation = run.confirmation;
      const passing = confirmation?.skip_digest !== undefined && confirmation.skip_digest === confirmed;
      if (run.status !== statuses.needs_confirmation || confirmation === undefined || !passing && confirmation.digest !== confirmed) refuse(errors.confirm_mismatch);
      if (passing) run.on_failure = codes.on_failure.skip;
      if (confirmation.reviewed !== undefined) {
        const stage = (run.fileRun ?? run.recordRun)!;
        stage.phase = phases.send;
        stage.cursor = 0;
        stage.reviewed = [];
        if (run.fileRun !== undefined) {
          run.fileRun.batchEnd = 0;
          run.fileRun.fileSample.length = 0;
        }
      }
      for (const write of confirmation.writes) run.confirmed.set(write.step + refSeparator + String(write.item), write);
      delete run.confirmation;
      return carry(run, context, signal);
    }
    if (run.status !== statuses.paused) throw new ApiOperationsError(errors.not_waiting.code, interleave(errors.not_waiting.parts, [run.status]));
    return carry(run, context, signal);
  };
}
