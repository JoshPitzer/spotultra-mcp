import { itemReference, states, type PlanStep } from "../planning/execution-contract.js";
import type { RunLifecycle } from "./lifecycle.js";
import type { RunProgressState, RunSelectionState, RunItemView, ProgressItem, DispatchCapability, StageProgress } from "./state.js";
import { ending, failing, passable } from "./codes.js";
import { appliesToItem, resultItem, runItems, runsOnce } from "./run-facts.js";
import { RunReturnedValues } from "./execution-returned-values.js";
import { RunStop } from "./run-errors.js";
import { catalogConfig, executionConfig, interleave, type InvocationContinuation, type InvocationContext, type InvocationOutcome, type Sleep } from "@spotultra/server-core";
import { runsConfig } from "./config.js";
import type { PendingWrite, ReviewedStage } from "./types.js";
import { assemble } from "./values.js";
import type { RunnerDependencies } from "./runner-types.js";
import type { RunTokens } from "./tokens.js";
import type { RunReview } from "./review.js";
import type { RunCatalog } from "./execution-catalog.js";
import { type RunInputs, type SealedValues, Waiting } from "./execution-inputs.js";
import type { RunLists } from "./execution-lists.js";
import type { RunSelection } from "./execution-selection.js";
import type { RunTransport } from "./execution-transport.js";
import { RunTrackedReads } from "./execution-tracked-reads.js";
import { executionGone, executionHeld, executionGoals, executionPassed } from "./execution-facts.js";
import { executionUnsigned, executionSignInPause } from "./execution-interruption.js";
import { RunOwnLists } from "./execution-own-lists.js";
import { RunReadStep } from "./execution-read-step.js";
import { RunWriteStep } from "./execution-write-step.js";
import { RunStepResults, TraversalOutcome, type PassGoneParent, type PassOverStep } from "./execution-step-results.js";
import { executionStepName, executionStepSays } from "./execution-failures.js";

const { codes, texts } = runsConfig;
const statuses = codes.statuses;
const outcomes = codes.outcomes;
const stops = codes.stop_reasons;
const phases = codes.phases;
const invoked = executionConfig.invoke.statuses;
const effects = catalogConfig.effects;

export class RunDispatch {
  private readonly trackedReads: RunTrackedReads;
  private readonly readStep: RunReadStep;
  private readonly writeStep: RunWriteStep;
  private readonly results: RunStepResults;

  get nextWriteAt(): number { return this.writeStep.nextWriteAt; }
  set nextWriteAt(value: number) { this.writeStep.nextWriteAt = value; }

  constructor(private readonly deps: Pick<RunnerDependencies, "invoker" | "disk" | "acceptedReads">, private readonly run: DispatchCapability, private readonly progress: Pick<RunProgressState, "flight" | "clearFlight" | "forgetResult" | "sent" | "withheld" | "item">, private readonly lifecycle: Pick<RunLifecycle, "status" | "stop">, private readonly context: InvocationContext, private readonly signal: AbortSignal, now: () => number, sleep: Sleep, private readonly catalog: RunCatalog, private readonly inputs: RunInputs, lists: RunLists, private readonly selection: RunSelection, transport: RunTransport, tokens: RunTokens, private readonly review: RunReview, selections: Pick<RunSelectionState, "accept">) {
    this.trackedReads = new RunTrackedReads(run, progress, inputs, catalog, transport, tokens, sleep, signal);
    this.results = new RunStepResults(run, deps.disk, deps.acceptedReads, tokens, new RunReturnedValues(run, tokens, catalog, selections));
    const passOver: PassOverStep = (item, goal, outcome) => this.passOver(item, goal, outcome);
    const passGone: PassGoneParent = (item, goal, outcome) => this.passGone(item, goal, outcome);
    this.readStep = new RunReadStep(progress, new RunOwnLists(run, catalog, lists, selection), selection, this.trackedReads, this.results, passOver, passGone);
    this.writeStep = new RunWriteStep(deps.invoker, deps.disk, run, progress, context, signal, now, sleep, catalog, inputs, transport, tokens, review, this.trackedReads, this.results, passOver);
  }

  async walkRange(allGoals: readonly PlanStep[], items: readonly ProgressItem[], once: ProgressItem | undefined, stage?: StageProgress<ReviewedStage>, only?: PlanStep): Promise<boolean | undefined> {
    const pending: PendingWrite[] = [];
    let stalled = false;
    const records = this.run.recordRun !== undefined;

    for (const item of items) {
      const goals = item === once ? allGoals.filter((step) => runsOnce(this.run, step.key)) : item.setRef ? allGoals.filter((step) => appliesToItem(step, item) || runsOnce(this.run, step.key) || resultItem(this.run, item, step.key) !== undefined) : allGoals;
      let held = false;
      for (const [position, goal] of goals.entries()) {
        if (only !== undefined && goal !== only) continue;
        if (runsOnce(this.run, goal.key) !== (item === once)) continue;
        if (item.withheld !== undefined && (held || goal.effect === effects.write)) {
          held = true;
          item.steps.set(goal.key, { outcome: outcomes.withheld, note: item.withheld });
          continue;
        }
        const done = item.steps.get(goal.key);
        if ((done?.outcome === invoked.completed || done?.outcome === invoked.accepted) && !await this.readsAgain(item, goal)) {
          this.results.awaitValues(item, goal);
          continue;
        }
        const current = item.steps.get(goal.key);
        const key = itemReference(goal.key, item.index);
        if (stage?.phase === phases.review && stage.approved.has(key)) continue;
        if (executionPassed(this.run, current)) break;
        const earlier = goals.slice(0, position).map((step) => executionHeld(this.run, item, step.key));
        if (earlier.some((result) => result !== undefined && ending.includes(result.outcome)) && !this.trackedReads.tracked(goal)) { this.endRecord(item, texts.after_accepted); break; }
        if (earlier.some((result) => result === undefined || result.outcome !== invoked.completed && result.outcome !== outcomes.awaiting_confirmation && !(result.outcome === invoked.accepted && this.trackedReads.tracked(goal)))) { stalled = true; break; }
        const waitsOn = goals.slice(0, position).filter((_, index) => earlier[index]?.outcome === outcomes.awaiting_confirmation).map((step) => step.key);
        if (current?.outcome === invoked.in_progress && current.continuation !== undefined) {
          const disposition = await this.resume(item, goal, current.continuation);
          if (disposition === TraversalOutcome.Break) break;
          if (disposition === TraversalOutcome.Return) return;
          this.results.awaitValues(item, goal);
          continue;
        }
        if (records && goal.effect === effects.write && stage?.phase === phases.send && !stage.approved.has(key)) {
          if (current?.outcome === outcomes.awaiting_confirmation) throw this.review.changedReview(goal.key, item);
          stalled = true;
          break;
        }
        if (!await this.selection.lookedUp(goal, item)) { stalled = true; break; }
        const given = this.givenValues(goal, item, waitsOn);
        if (given === undefined) { stalled = true; break; }
        const { entries, pending: awaited } = given;
        const unplaced: string[] = [];
        const values = assemble(entries, await this.catalog.slots(goal.operation), unplaced);
        const misplaced = unplaced.filter((member) => this.run.plan.inputs.find((input) => input.step === goal.key && input.member === member)?.state !== states.fixed);
        if (misplaced.length) throw new RunStop(stops.value_unplaceable, interleave(texts.value_unplaceable, [[...new Set(misplaced)].join(texts.list_separator), goal.operation]));
        this.inputs.verifyReusedScopes(goal, item, waitsOn);
        if (item.steps.get(goal.key) === undefined) this.inputs.takenRecords(goal, item);
        const outcome = goal.effect === effects.read
          ? await this.readStep.execute(item, goal, values, entries, waitsOn, awaited)
          : await this.writeStep.execute(item, goal, values, waitsOn, pending, records, current, stage, awaited);
        if (outcome === TraversalOutcome.Stall) { stalled = true; break; }
        if (outcome === TraversalOutcome.Break) break;
        if (outcome === TraversalOutcome.Return) return;
        this.results.awaitValues(item, goal);
      }
    }
    if (stage?.phase === phases.review) {
      const item = items[0]!;
      const goals = allGoals.filter((step) => appliesToItem(step, item) || runsOnce(this.run, step.key));
      const rehearsals = goals.flatMap((goal) => {
        const write = runsOnce(this.run, goal.key) === (item === once) ? stage.approved.get(itemReference(goal.key, item.index)) : undefined;
        return write === undefined ? [] : [write];
      });
      await this.inputs.rehearse(goals, items, rehearsals);
    }
    if (pending.length) {
      this.selection.ownSelections(allGoals, items);
      await this.inputs.rehearse(allGoals, items, pending);
      this.review.confirm(pending);
      return;
    }
    return stalled;
  }

  decide(item: RunItemView, goal: PlanStep, ref: string, token: string): Promise<void> {
    return this.results.decide(this.progress.item(item), goal, ref, token);
  }

  lacks(item: RunItemView, goal: PlanStep): boolean {
    return this.results.lacks(item, goal);
  }

  private async readsAgain(item: ProgressItem, goal: PlanStep): Promise<boolean> {
    if (!this.results.outdated(item, goal)) return false;
    if (this.results.keptInLists(item, goal)) {
      this.progress.forgetResult(item, goal.key);
      return true;
    }
    await this.results.collectAgain(item, goal);
    return false;
  }

  private givenValues(goal: PlanStep, item: ProgressItem, waitsOn: readonly string[]): SealedValues | undefined {
    try { return { entries: this.inputs.memberValues(goal.key, item), pending: [] }; }
    catch (error) {
      if (!(error instanceof Waiting)) throw error;
      return this.inputs.sealedValues(goal.key, item, waitsOn);
    }
  }

  private async resume(item: ProgressItem, goal: PlanStep, continuation: InvocationContinuation): Promise<TraversalOutcome> {
    this.progress.flight(item, goal.key);
    let outcome: InvocationOutcome;
    try { outcome = await this.deps.invoker.resume(continuation, this.context, this.signal, { project: this.run.projection }); }
    finally { this.progress.clearFlight(); }
    if (executionUnsigned(outcome)) throw executionSignInPause(outcome);
    this.results.record(item, goal, outcome);
    await this.results.settle(item, goal);
    if (outcome.continuation === undefined) this.deps.invoker.release(continuation.composed);
    if (this.ends(goal, outcome)) return TraversalOutcome.Continue;
    if (outcome.status !== invoked.completed) return this.passOver(item, goal, outcome) ? TraversalOutcome.Break : TraversalOutcome.Return;
    return TraversalOutcome.Continue;
  }

  private ends(goal: PlanStep, outcome: InvocationOutcome): boolean {
    return goal.effect === effects.write && ending.includes(outcome.status) && this.trackedReads.trackedBy(goal) === undefined;
  }

  private endRecord(item: ProgressItem, note: string): void {
    this.release(note, item);
    const stage = this.run.fileRun ?? this.run.recordRun;
    if (stage?.phase === phases.send) {
      for (const goal of executionGoals(this.run)) if (runsOnce(this.run, goal.key) === (item === this.run.once)) this.review.dropApproved(stage, itemReference(goal.key, item.index));
    }
    for (const later of executionGoals(this.run)) if (appliesToItem(later, item) && !runsOnce(this.run, later.key) && !item.steps.has(later.key)) item.steps.set(later.key, { outcome: outcomes.not_sent, note });
  }

  private passOver(item: ProgressItem, goal: PlanStep, outcome: InvocationOutcome): boolean {
    if (this.passGone(item, goal, outcome)) return true;
    if (this.run.on_failure === undefined || !passable.includes(outcome.status) || runsOnce(this.run, goal.key)) { this.halt(item, goal, outcome); return false; }
    this.endRecord(item, texts.record_skipped);
    return true;
  }

  private passGone(item: ProgressItem, goal: PlanStep, outcome: InvocationOutcome): boolean {
    if (runsOnce(this.run, goal.key) || !executionGone(this.run, outcome.status, outcome.http_status)) return false;
    this.endRecord(item, texts.record_skipped);
    return true;
  }

  release(note: string, item?: ProgressItem): void {
    for (const [key, write] of this.run.confirmed) {
      this.deps.invoker.release(write.composed);
      this.review.forgetConfirmed(key);
    }
    for (const other of item === undefined ? runItems(this.run) : [item]) for (const result of this.progress.item(other).steps.values()) if (result.outcome === outcomes.awaiting_confirmation) { result.outcome = outcomes.not_sent; result.note = note; }
  }

  private halt(item: ProgressItem, goal: PlanStep, outcome: InvocationOutcome): void {
    if (outcome.status === invoked.in_progress && (outcome.continuation !== undefined || goal.effect === effects.read)) {
      this.lifecycle.status(statuses.paused);
      this.lifecycle.stop({ reason: outcome.status, detail: goal.key });
      return;
    }
    this.lifecycle.status(failing.includes(outcome.status) ? statuses.failed : statuses.stopped);
    this.lifecycle.stop({ reason: outcome.status, detail: executionStepSays(executionStepName(goal.key, item.name), goal.operation, outcome) });
    this.release(texts.not_sent);
  }
}
