import { runRequestMembers } from "../protocol/runs.js";
import { answerModes, bindings, lookupListRef, parsePlanRequest, planRequestMembers, planView, replyMembers, requestAnswers, sourceKey, statedAnswers, type Question } from "../planning/execution-contract.js";
import { RunStateOwner } from "./state.js";
import { RunLifecycle } from "./lifecycle.js";
import { choiceItem, choiceScope, inputOf, listedIn, lookupStepFor, planStep, poolMembers, repetition } from "./run-facts.js";
import { ApiOperationsError, KEYS, catalogConfig, interleave, isAnyOfLookup, isLoaded, isObject, refuse, type InvocationContext, type JsonObject, type JsonValue, type Sleep } from "@spotultra/server-core";
import { runsConfig } from "./config.js";
import type { RunnerDependencies } from "./runner-types.js";
import type { Confirmation, ReturnedNothing, RunState } from "./types.js";
import { chosenIn } from "./tokens.js";
import { Execution } from "./execution.js";
import { asksReturned, chosenToken } from "./returned-records.js";
import type { createRunFactory } from "./run-creation.js";
import type { createRunPersistence } from "./persistence.js";

const { codes, errors, limits, members, texts } = runsConfig;
const statuses = codes.statuses;
const tokenKinds = codes.token_kinds;
const requestNames = planRequestMembers;
const toolArguments = runRequestMembers;
const modeNames = toolArguments.modes;
const runModes: readonly string[] = [requestNames.answers, ...Object.values(modeNames)];
const running = limits.running_status;
const effects = catalogConfig.effects;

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
  function listPins(run: RunState, answers: JsonObject): JsonObject {
    const parsed = parsePlanRequest({ [requestNames.goal]: run.request.goal, [requestNames.answers]: answers }).answers;
    return Object.fromEntries(Object.entries(parsed).flatMap(([ref, answer]) => {
      const step = answer.token === undefined ? undefined : lookupStepFor(run, ref);
      const input = step?.serves === undefined ? undefined : inputOf(run, step.serves);
      const owner = input === undefined ? undefined : planStep(run, input.step)?.operation;
      const loaded = owner === undefined ? undefined : deps.corpus.valueSource(owner);
      const lookup = isLoaded(loaded) ? loaded.document[KEYS.members].find((member) => member[KEYS.member] === input?.member)?.[KEYS.lookup] : undefined;
      const picked = answer.token === undefined ? undefined : run.tokens.get(answer.token);
      const source = (step === undefined || picked === undefined ? undefined : listedIn(poolMembers(run, step), picked))?.source ?? step?.source;
      const pin = lookupListRef(ref);
      return source === undefined || lookup === undefined || !isAnyOfLookup(lookup) || Object.hasOwn(answers, pin) ? [] : [[pin, { [answerModes.branch]: sourceKey(source) }]];
    }));
  }

  async function choose(run: RunState, answers: JsonObject, context: InvocationContext, signal: AbortSignal): Promise<boolean> {
    const entries = Object.entries(statedAnswers(parsePlanRequest({ [requestNames.goal]: run.request.goal, [requestNames.answers]: answers })));
    if (run.status !== statuses.needs_answer || entries.length !== 1) refuse(errors.answers_after_writes);
    const [ref, answer] = entries[0]!;
    const question = run.questions.find((entry) => entry.ref === ref);
    const step = lookupStepFor(run, ref);
    const binding = inputOf(run, step?.serves ?? ref)?.binding;
    const item = choiceItem(run, question);
    if (question === undefined || step?.source === undefined || binding?.kind !== bindings.select && binding?.kind !== bindings.elements && !(step.repeat !== undefined && binding?.kind === bindings.each) || step.repeat !== undefined && item === undefined) refuse(errors.answers_after_writes);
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
    const pool = poolMembers(run, step);
    if (token === undefined || token.kind !== tokenKinds.record || listedIn(pool, token) === undefined) refuse(errors.answers_after_writes);
    new RunStateOwner(run).selection.accept(step.key, step.repeat !== undefined && binding?.kind === bindings.each ? undefined : chosenIn(token, pool), () => ({ ref, token: key,
      ...(step.repeat === undefined ? {} : { item: item!.index, scope: choiceScope(run, item!, step), ...(isObject(question.facts?.selection_spec) ? { selection: question.facts.selection_spec } : {}) }),
    }), step.repeat === undefined ? undefined : item);
    new RunLifecycle(run).resetReview();
    return true;
  }

  function namedChoice(run: RunState, answers: JsonObject): { readonly question: Question; readonly token: string } | undefined {
    const [question] = run.questions;
    if (run.status !== statuses.needs_answer || question === undefined || !asksReturned(question)) return undefined;
    const token = chosenToken(question, parsePlanRequest({ [requestNames.goal]: run.request.goal, [requestNames.answers]: answers }).answers);
    return token === undefined ? undefined : { question, token };
  }

  function waitingFor(run: RunState, answers: JsonObject): { readonly producer: string; readonly steps: readonly string[]; readonly rematches: boolean } | undefined {
    if (!run.sent || run.stop?.reason !== codes.stop_reasons.returned_nothing) return undefined;
    const { step, inputs, lists, steps } = run.stop.facts as unknown as ReturnedNothing;
    const refs = Object.keys(answers);
    const producer = planStep(run, step);
    if (producer === undefined || producer.repeat !== undefined && producer.effect === effects.read || !refs.every((ref) => inputs.includes(ref) || lists.includes(ref))) return undefined;
    return { producer: step, steps, rematches: refs.some((ref) => lists.includes(ref)) };
  }

  async function working<T>(run: RunState, work: () => Promise<T>): Promise<T> {
    new RunLifecycle(run).busy(true);
    try { return await work(); }
    finally { new RunLifecycle(run).busy(false); }
  }

  function planned(run: RunState, answers: Readonly<Record<string, unknown>>): ReturnType<ExistingRunWork["plan"]> {
    return working(run, () => plan({ [requestNames.goal]: run.request.goal as unknown as JsonValue, [requestNames.answers]: answers as JsonObject }));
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
        return { ...view(run), [members.sections.review_changed]: texts.approval_changed };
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
          await working(run, async () => {
            new RunLifecycle(run).questions([await new Execution(deps, run, context, signal, now, sleep).expandChoices(question)]);
            await persist(run);
          });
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
      const named = namedChoice(run, answers);
      if (named !== undefined) {
        await working(run, () => new Execution(deps, run, context, signal, now, sleep).decide(named.question, named.token));
        new RunLifecycle(run).resetReview();
        return carry(run, context, signal);
      }
      const given = waitingFor(run, answers);
      if (given !== undefined) {
        const computed = await planned(run, { ...requestAnswers(run.request.answers), ...answers });
        if (!computed.plan.runnable) throw new ApiOperationsError(errors.not_runnable.code, errors.not_runnable.message, { [replyMembers.reply]: planView(computed.plan) });
        if (repetition(computed.plan) !== repetition(run.plan)) refuse(errors.repeats_after_writes);
        new RunLifecycle(run).valuesGiven(computed, given.producer, given.steps, (composed) => deps.invoker.release(composed));
        if (given.rematches) new Execution(deps, run, context, signal, now, sleep).matchAgain();
        return carry(run, context, signal);
      }
      if (run.sent || run.questions.some((question) => typeof question.facts?.request_item === "number")) {
        const chosen = await working(run, async () => {
          if (await choose(run, answers, context, signal)) return true;
          await persist(run);
          return false;
        });
        return chosen ? carry(run, context, signal) : statusView(run);
      }
      const computed = await planned(run, { ...requestAnswers(run.request.answers), ...listPins(run, answers), ...answers });
      new RunLifecycle(run).replan(computed, (composed) => deps.invoker.release(composed), now);
      if (!computed.plan.runnable) {
        new RunLifecycle(run).status(statuses.needs_answer);
        new RunLifecycle(run).questions([...computed.plan.questions]);
        stopped(run);
        await persist(run);
        return statusView(run);
      }
      return carry(run, context, signal);
    }
    if (request[modeNames.discard] !== undefined) {
      const confirmation = run.confirmation;
      if (run.status !== statuses.needs_confirmation || confirmation === undefined) throw new ApiOperationsError(errors.not_waiting.code, interleave(errors.not_waiting.parts, [run.status]));
      new RunLifecycle(run).discard(confirmation, (composed) => deps.invoker.release(composed), () => stopped(run));
      await persist(run);
      return statusView(run);
    }
    if (confirmed !== undefined) {
      const confirmation = run.confirmation;
      const passing = confirmation?.skip_digest !== undefined && confirmation.skip_digest === confirmed;
      if (run.status !== statuses.needs_confirmation || confirmation === undefined || !passing && confirmation.digest !== confirmed) refuse(errors.confirm_mismatch);
      new RunLifecycle(run).approve(confirmation, passing);
      return carry(run, context, signal);
    }
    if (run.status !== statuses.paused) throw new ApiOperationsError(errors.not_waiting.code, interleave(errors.not_waiting.parts, [run.status]));
    if (run.stop?.reason === codes.stop_reasons.returned_nothing) new Execution(deps, run, context, signal, now, sleep).readAgain();
    return carry(run, context, signal);
  };
}
