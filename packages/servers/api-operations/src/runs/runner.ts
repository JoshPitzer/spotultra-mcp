import { updateRecordProgress } from "./progress.js";
import { choiceItem, choiceScope, inputOf } from "./run-facts.js";
import { ended } from "./codes.js";
import { Cancelled, Closing, refuse } from "./run-errors.js";
import { ApiOperationsError, WorkRegistry, defaultSleep, executionConfig, interleave, isObject, ownerKey, resolveSelect, type InvocationContext, type JsonObject, type JsonValue } from "@spotultra/server-core";
import { bindings, repeatsPerRecord, requestAnswers, roles, parsePlanRequest, type Answer } from "../planning/index.js";
import { runsConfig } from "./config.js";
import type { Confirmation, RunState } from "./types.js";
import { goalResults, runView } from "./view.js";
import { planningConfig } from "../planning/config.js";
import type { RunnerDependencies, Runner } from "./runner-types.js";
import { chosen } from "./tokens.js";
import { clearStage, clearFileStage } from "./review.js";
import { Execution } from "./execution.js";
import { createRunFactory } from "./run-creation.js";
import { createRunPersistence } from "./persistence.js";

const { codes, errors, limits, texts } = runsConfig;
const statuses = codes.statuses;
const outcomes = codes.outcomes;
const phases = codes.phases;
const tokenKinds = codes.token_kinds;
const invoked = executionConfig.invoke.statuses;
const argumentNames = executionConfig.arguments;
const requestNames = planningConfig.answers.request;
const toolArguments = planningConfig.arguments;
const modeNames = toolArguments.modes;
const runModes: readonly string[] = [requestNames.answers, ...Object.values(modeNames)];
const running = limits.running_status;
const followed = invoked.in_progress;
const projectionKeys: readonly string[] = [argumentNames.select, argumentNames.max_items, argumentNames.max_bytes];
const refSeparator = planningConfig.refs.separator;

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
  return Object.freeze({
    handle: (request: JsonObject, context: InvocationContext, signal: AbortSignal): Promise<JsonObject> => duringCall(async (pin) => {
      const owner = ownerKey(context);
      const runId = request[toolArguments.run_id];
      if (typeof runId !== "string") {
        if (typeof request[toolArguments.plan_sha256] !== "string" || request[requestNames.goal] === undefined) refuse(errors.request_invalid);
        const startToken = request[toolArguments.start_token];
        if (startToken !== undefined && (typeof startToken !== "string" || startToken.length === 0)) refuse(errors.request_invalid);
        const repeated = startToken === undefined ? undefined : await startedRun(owner, startToken, context, pin);
        if (repeated !== undefined) return settle(repeated, signal);
        const computed = await plan(request);
        if (computed.plan.plan_sha256 !== request[toolArguments.plan_sha256]) refuse(errors.plan_changed);
        if (!computed.plan.runnable) refuse(errors.not_runnable);
        const projection: Record<string, unknown> = {};
        for (const key of projectionKeys) if (request[key] !== undefined) projection[key] = request[key];
        const selecting = projection[argumentNames.select];
        if (Array.isArray(selecting)) {
          const stated = selecting.filter((path): path is string => typeof path === "string");
          const returned = new Set<string>();
          let known = true;
          for (const step of computed.plan.steps) {
            if (step.role !== roles.goal) continue;
            const selectable = (await deps.corpus.form(step.operation)).selectable;
            if (selectable === undefined) known = false;
            else for (const path of selectable) returned.add(path);
          }
          const unknown = known ? resolveSelect([...returned], stated).unknown : [];
          if (unknown.length) {
            const listed = [...returned].slice(0, errors.select_unknown.max_listed);
            const more = returned.size > listed.length ? interleave(errors.select_unknown.more, [String(returned.size - listed.length)]) : "";
            throw new ApiOperationsError(errors.select_unknown.code, interleave(errors.select_unknown.parts, [unknown.map((name) => JSON.stringify(name)).join(texts.list_separator), listed.join(texts.list_separator) + more]));
          }
        }
        const earlier = startToken === undefined ? undefined : await startedRun(owner, startToken, context, pin);
        if (earlier !== undefined) return settle(earlier, signal);
        const concurrent = startToken === undefined ? undefined : deps.store.started(owner, startToken);
        const admitted = concurrent === undefined ? undefined : deps.store.run(concurrent, owner);
        if (admitted) return settle(admitted, signal);
        const run = deps.store.create(owner, (id) => fresh(id, owner, startToken, computed, projection));
        pin(run.id);
        await deps.disk?.hold(run.id);
        return carry(run, context, signal);
      }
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
    }),
    idle: () => working.idle(),
    close: () => {
      working.abortAll(new Closing());
      void working.idle().then(() => deps.disk?.releaseAll()).catch(() => undefined);
    },
  });
}

export type { Answer };
