import { itemReference, type PlanStep } from "../planning/execution-contract.js";
import { executionConfig, interleave, type ComposedInvocation, type InvocationContext, type InvocationOutcome, type InvocationStatus, type OperationInvoker, type Sleep } from "@spotultra/server-core";
import type { ProgressItem, WriteStepCapability, RunProgressState, StageProgress } from "./state.js";
import { runsConfig } from "./config.js";
import { progressPlace } from "./run-facts.js";
import { RunStop } from "./run-errors.js";
import type { PendingValue, PendingWrite, ReviewedStage, StepResult } from "./types.js";
import type { RunDisk } from "./persistence-contracts.js";
import type { RunCatalog } from "./execution-catalog.js";
import type { RunInputs } from "./execution-inputs.js";
import type { RunTransport } from "./execution-transport.js";
import type { RunTokens } from "./tokens.js";
import type { RunReview } from "./review.js";
import { sealedDisplay } from "./sealed-request.js";
import { assemble } from "./values.js";
import type { RunTrackedReads } from "./execution-tracked-reads.js";
import { executionInterrupted, executionUnsigned, executionSignInPause } from "./execution-interruption.js";
import { TraversalOutcome, type RunStepResults, type PassOverStep } from "./execution-step-results.js";

const { codes, disk, limits, members, texts } = runsConfig;
const outcomes = codes.outcomes;
const stops = codes.stop_reasons;
const phases = codes.phases;
const errorMembers = members.error;
const invoked = executionConfig.invoke.statuses;
const uncertainMessage = executionConfig.invoke.uncertain_message;

export class RunWriteStep {
  nextWriteAt = 0;

  constructor(private readonly invoker: Pick<OperationInvoker, "send" | "release" | "uncertain" | "uncertainDecision">, private readonly disk: Pick<RunDisk, "progress"> | undefined, private readonly run: WriteStepCapability, private readonly progress: Pick<RunProgressState, "flight" | "clearFlight" | "sent" | "withheld">, private readonly context: InvocationContext, private readonly signal: AbortSignal, private readonly now: () => number, private readonly sleep: Sleep, private readonly catalog: Pick<RunCatalog, "preparedForm" | "slots" | "path">, private readonly inputs: Pick<RunInputs, "unlistedTarget" | "targetOrigin" | "sealedValues">, private readonly transport: Pick<RunTransport, "compose">, private readonly tokens: Pick<RunTokens, "written">, private readonly review: Pick<RunReview, "changedReview" | "requestTargetProof" | "dropApproved" | "restoreApproved" | "forgetConfirmed" | "reviewWrite" | "addReview">, private readonly trackedReads: Pick<RunTrackedReads, "trackedBy">, private readonly results: Pick<RunStepResults, "record" | "settle">, private readonly passOver: PassOverStep) {}

  async execute(item: ProgressItem, goal: PlanStep, values: Record<string, unknown>, waitsOn: readonly string[], pending: PendingWrite[], records: boolean, current: Readonly<StepResult> | undefined, stage: StageProgress<ReviewedStage> | undefined, awaited: readonly PendingValue[]): Promise<TraversalOutcome> {
    const key = itemReference(goal.key, item.index);
    const confirmed = this.run.confirmed.get(key);
    const approved = stage?.phase === phases.send ? stage.approved.get(key) : undefined;
    if (stage?.phase === phases.send && approved === undefined) {
      if (current?.outcome === outcomes.awaiting_confirmation) throw this.review.changedReview(goal.key, item);
      return TraversalOutcome.Stall;
    }
    if (confirmed !== undefined || approved !== undefined) {
      if (waitsOn.length) return TraversalOutcome.Stall;
      if (records) {
        this.inputs.unlistedTarget(goal, item);
        if (this.inputs.targetOrigin(goal, item) !== undefined) throw this.review.changedReview(goal.key, item);
      }
      await this.throttle();
      const sealed = (confirmed ?? approved)?.pending_values;
      const composed = sealed === undefined && confirmed !== undefined ? confirmed.composed : await this.compose(goal, values, item);
      const proven = sealed === undefined ? composed : await this.resealed(goal, item, sealed);
      if (proven !== undefined && proven !== composed) this.invoker.release(proven);
      const expected = approved ?? confirmed!.composed;
      if (proven === undefined || proven.sha256 !== expected.sha256 || approved !== undefined && ((records ? proven.review_sha256 ?? proven.sha256 : proven.review_sha256) !== approved.review_sha256 || records && this.review.requestTargetProof(goal.key, item) !== approved.targetProof)) {
        this.invoker.release(composed);
        throw this.review.changedReview(goal.key, item);
      }
      if (approved !== undefined || sealed !== undefined) {
        if (this.invoker.uncertain(composed, this.context)) {
          this.invoker.release(composed);
          throw new RunStop(stops.uncertain_earlier, uncertainMessage, undefined, undefined, this.invoker.uncertainDecision?.(composed, this.context));
        }
        if (this.signal.aborted) {
          this.invoker.release(composed);
          throw executionInterrupted(this.signal);
        }
      }
      const sentBefore = this.run.sent;
      if (approved !== undefined) {
        this.review.dropApproved(stage!, key);
        this.progress.sent(true);
      }
      let outcome: InvocationOutcome;
      await this.tokens.written();
      await this.disk?.progress(this.run.id, { event: disk.events.sending, ...progressPlace(this.run, item, goal.key), sha256: composed.sha256 });
      this.progress.flight(item, goal.key);
      try { outcome = await this.invoker.send(composed, this.context, this.signal, { project: this.run.projection }); }
      catch {
        outcome = { status: invoked.uncertain as InvocationStatus, sent: true, error: { [errorMembers.detail]: texts.uncertain } };
      } finally { this.progress.clearFlight(); }
      if (executionUnsigned(outcome)) {
        if (sealed !== undefined) this.invoker.release(composed);
        if (approved !== undefined) this.review.restoreApproved(stage!, key, approved);
        this.progress.sent(sentBefore);
        await this.disk?.progress(this.run.id, { event: disk.events.settled, ...progressPlace(this.run, item, goal.key), result: { outcome: outcomes.not_sent, note: texts.sign_in_not_sent } });
        throw executionSignInPause(outcome);
      }
      this.progress.sent(true);
      this.review.forgetConfirmed(key);
      if (confirmed !== undefined && confirmed.composed !== composed) this.invoker.release(confirmed.composed);
      if (outcome.continuation === undefined) this.invoker.release(composed);
      if (outcome.retry_after_ms !== undefined) this.nextWriteAt = this.now() + outcome.retry_after_ms;
      this.results.record(item, goal, outcome);
      await this.results.settle(item, goal);
      if (outcome.status === invoked.accepted) return TraversalOutcome.Continue;
      if (outcome.status !== invoked.completed) return this.passOver(item, goal, outcome) ? TraversalOutcome.Break : TraversalOutcome.Return;
      return TraversalOutcome.Continue;
    }
    this.inputs.unlistedTarget(goal, item);
    const foreign = this.inputs.targetOrigin(goal, item);
    if (foreign !== undefined) {
      const reason = interleave(texts.withheld, [foreign.operation, goal.operation]);
      this.progress.withheld([{ name: item.name.length ? item.name : String(foreign.key), id: foreign.key, found_through: foreign.operation, reason }]);
      item.steps.set(goal.key, { outcome: outcomes.withheld, note: reason });
      throw new RunStop(stops.in_kind_only, reason);
    }
    const composed = awaited.length === 0 ? await this.compose(goal, values, item) : await this.sealable(goal, values, item);
    if (composed === undefined) return TraversalOutcome.Stall;
    if (this.invoker.uncertain(composed, this.context)) {
      this.invoker.release(composed);
      throw new RunStop(stops.uncertain_earlier, uncertainMessage, undefined, undefined, this.invoker.uncertainDecision?.(composed, this.context));
    }
    const write: PendingWrite = { step: goal.key, item: item.index, composed, ...(awaited.length ? { pending_values: awaited, shown: sealedDisplay(composed.display, this.catalog.path(goal.operation), awaited) } : {}), ...(waitsOn.length ? { after: waitsOn } : {}), ...(this.catalog.preparedForm(goal.operation)?.accepted_only === true && this.trackedReads.trackedBy(goal) === undefined ? { accepted_only: true as const } : {}) };
    if (stage === undefined) pending.push(write);
    else {
      try {
        const reviewed = this.review.reviewWrite(write, item, records);
        this.review.addReview(stage, key, reviewed);

      } finally { this.invoker.release(composed); }
    }
    item.steps.set(goal.key, { outcome: outcomes.awaiting_confirmation });
    return TraversalOutcome.Continue;
  }

  private compose(goal: PlanStep, values: Record<string, unknown>, item: ProgressItem): Promise<ComposedInvocation> {
    return this.transport.compose(goal.operation, values, item.name, this.reviewKey(itemReference(goal.key, item.index)), item.localFile);
  }

  private async sealable(goal: PlanStep, values: Record<string, unknown>, item: ProgressItem): Promise<ComposedInvocation | undefined> {
    try { return await this.compose(goal, values, item); }
    catch (error) {
      if (error instanceof RunStop && error.reason === stops.compose_refused) return undefined;
      throw error;
    }
  }

  private async resealed(goal: PlanStep, item: ProgressItem, sealed: readonly PendingValue[]): Promise<ComposedInvocation | undefined> {
    const given = this.inputs.sealedValues(goal.key, item, [...new Set(sealed.map((entry) => entry.step))]);
    return given === undefined ? undefined : this.sealable(goal, assemble(given.entries, await this.catalog.slots(goal.operation)), item);
  }

  private reviewKey(key: string): string {
    return JSON.stringify([this.run.id, key]);
  }

  private async throttle(): Promise<void> {
    const wait = this.nextWriteAt - this.now();
    if (wait <= 0) return;
    if (this.run.fileRun === undefined && this.run.recordRun === undefined || this.run.notes.length < limits.max_names) this.run.notes.push(interleave(texts.throttled_pause, [String(wait)]));
    try { await this.sleep(wait, this.signal); }
    catch (error) {
      if ((this.run.fileRun !== undefined || this.run.recordRun !== undefined) && this.signal.aborted) throw executionInterrupted(this.signal);
      throw error;
    }
  }
}
