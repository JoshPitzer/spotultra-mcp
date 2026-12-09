import type { ComposedInvocation } from "@spotultra/server-core";
import { executionConfig } from "@spotultra/server-core";
import { repeatsPerRecord, type Question } from "../planning/index.js";
import { runsConfig } from "./config.js";
import { planningConfig } from "../planning/config.js";
import { ended } from "./codes.js";
import { clearStage, clearFileStage } from "./review.js";
import type { RunStop } from "./run-errors.js";
import type { RunState, Confirmation } from "./types.js";
import type { RunRecord } from "./persistence-contracts.js";
import type { Replayed } from "./replay.js";
import type { Restored } from "./execution-recovery.js";
import type { createRunFactory } from "./run-creation.js";

const { codes, limits, texts } = runsConfig;
const statuses = codes.statuses;
const outcomes = codes.outcomes;
const phases = codes.phases;
const running = limits.running_status;
const signInCodes: readonly string[] = [executionConfig.codes.delegated_identity_unavailable];
const pausing: readonly string[] = [limits.paused_reason, ...signInCodes];
const refSeparator = planningConfig.refs.separator;
type Release = (composed: ComposedInvocation) => void;
type Computed = Awaited<ReturnType<ReturnType<typeof createRunFactory>["plan"]>>;

export class RunLifecycle {
  constructor(private readonly run: RunState) {}

  busy(value: boolean): void { this.run.busy = value; }
  status(value: RunState["status"]): void { this.run.status = value; }
  stop(value: NonNullable<RunState["stop"]>): void { this.run.stop = value; }
  questions(value: Question[]): void { this.run.questions = value; }
  stopped(now: () => number): void { this.run.busy = false; this.run.stopped_at = now(); }
  previousApproval(value: RunState["previousApproval"]): void {
    if (value === undefined) delete this.run.previousApproval;
    else this.run.previousApproval = value;
  }

  beginAdvance(): void {
    this.run.questions = [];
    if (this.run.items === undefined && this.run.nestedSelection === undefined && this.run.childMatches === undefined) { this.run.childReads.clear(); this.run.gone.length = 0; this.run.goneParents = new WeakMap(); this.run.unreadable.length = 0; }
    delete this.run.stop;
  }

  halted(error: RunStop, release: (note: string) => void): void {
    this.run.stop = { reason: error.reason, detail: error.detail, ...(error.facts === undefined ? {} : { facts: error.facts }) };
    if (error.question !== undefined) { this.run.questions = [error.question]; this.run.status = statuses.needs_answer; }
    else this.run.status = pausing.includes(error.reason) ? statuses.paused : statuses.stopped;
    if (this.run.status === statuses.stopped && this.run.fileRun !== undefined) {
      clearFileStage(this.run.fileRun);
      delete this.run.fileRun.inventory;
      release(texts.not_sent);
    }
    if (this.run.status === statuses.stopped && this.run.recordRun !== undefined) {
      clearStage(this.run.recordRun);
      release(texts.not_sent);
    }
    if (this.run.status === statuses.stopped) {
      delete this.run.nestedSelection;
      delete this.run.childMatches;
      delete this.run.recordConditions;
      delete this.run.offsetReads;
    }
  }

  cancel(release: Release): void {
    for (const write of this.run.confirmation?.writes ?? []) release(write.composed);
    delete this.run.confirmation;
    for (const write of this.run.confirmed.values()) release(write.composed);
    this.run.confirmed.clear();
    for (const item of [...this.run.once === undefined ? [] : [this.run.once], ...this.run.items ?? []]) {
      for (const result of item.steps.values()) {
        if (result.outcome === outcomes.awaiting_confirmation || result.outcome === outcomes.not_sent && result.note === texts.not_sent) { result.outcome = outcomes.not_sent; result.note = texts.not_sent_cancelled; }
      }
    }
    if (this.run.fileRun !== undefined) clearFileStage(this.run.fileRun);
    if (this.run.recordRun !== undefined) clearStage(this.run.recordRun);
    delete this.run.nestedSelection;
    delete this.run.childMatches;
    delete this.run.recordConditions;
    delete this.run.offsetReads;
    delete this.run.in_flight;
    this.run.questions = [];
    this.run.status = statuses.stopped;
    this.run.stop = { reason: limits.cancelled_reason, detail: texts.cancelled };
  }

  replan(computed: Computed, release: Release, now: () => number): void {
    for (const item of [...this.run.once === undefined ? [] : [this.run.once], ...this.run.items ?? []]) {
      for (const result of item.steps.values()) if (result.continuation !== undefined) release(result.continuation.composed);
    }
    if (this.run.stopped_at !== undefined && now() - this.run.stopped_at >= limits.review_recheck_ms) {
      this.run.reads.clear();
      this.run.unions.clear();
      this.run.ownReads.clear();
      this.run.lookups.clear();
      this.run.kinFailures.clear();
    }
    delete this.run.recheckTargets;
    this.run.request = computed.request;
    this.run.plan = computed.plan;
    this.run.selections = new Map();
    this.run.withheld = [];
    delete this.run.items;
    delete this.run.loadedScopes;
    delete this.run.once;
    for (const write of this.run.confirmation?.writes ?? []) release(write.composed);
    delete this.run.confirmation;
    delete this.run.on_failure;
    for (const write of this.run.confirmed.values()) release(write.composed);
    this.run.confirmed.clear();
    delete this.run.fileRun;
    delete this.run.recordRun;
    delete this.run.nestedSelection;
    delete this.run.childMatches;
    delete this.run.recordConditions;
    delete this.run.offsetReads;
    delete this.run.discarded;
    delete this.run.stop;
  }

  resetReview(): void {
    if (this.run.fileRun?.phase === phases.review) clearFileStage(this.run.fileRun);
    if (this.run.recordRun?.phase === phases.review) clearStage(this.run.recordRun);
  }

  discard(confirmation: Confirmation, release: Release, stopped: () => void): void {
    for (const write of confirmation.writes) release(write.composed);
    delete this.run.confirmation;
    for (const item of [...this.run.once === undefined ? [] : [this.run.once], ...this.run.items ?? []]) for (const result of item.steps.values()) if (result.outcome === outcomes.awaiting_confirmation) { result.outcome = outcomes.not_sent; result.note = texts.discarded_note; }
    this.run.status = statuses.stopped;
    this.run.discarded = confirmation.reviewed?.length ?? confirmation.writes.length;
    if (this.run.fileRun !== undefined) clearFileStage(this.run.fileRun);
    if (this.run.recordRun !== undefined) clearStage(this.run.recordRun);
    stopped();
    this.run.stop = { reason: limits.discarded_reason, detail: this.run.sent ? texts.discarded_after_writes : texts.discarded };
  }

  approve(confirmation: Confirmation, passing: boolean): void {
    if (passing) this.run.on_failure = codes.on_failure.skip;
    if (confirmation.reviewed !== undefined) {
      const stage = (this.run.fileRun ?? this.run.recordRun)!;
      stage.phase = phases.send;
      stage.cursor = 0;
      stage.reviewed = [];
      if (this.run.fileRun !== undefined) {
        this.run.fileRun.batchEnd = 0;
        this.run.fileRun.fileSample.length = 0;
      }
    }
    for (const write of confirmation.writes) this.run.confirmed.set(write.step + refSeparator + String(write.item), write);
    delete this.run.confirmation;
  }

  settleLoaded(record: RunRecord, replayed: Replayed, restored: Restored): void {
    const stop = record.stop as unknown as RunState["stop"];
    if (ended.includes(record.status)) {
      this.run.status = record.status as RunState["status"];
      if (stop !== undefined) this.run.stop = stop;
    } else if (replayed.unsettled.length || replayed.uncertain) {
      this.run.status = statuses.stopped;
      this.run.stop = { reason: limits.uncertain_reason, detail: texts.uncertain_restart };
    } else if (restored.status !== undefined && restored.stop !== undefined) {
      this.run.status = restored.status;
      this.run.stop = restored.stop;
    } else if (!restored.restored) {
      if (!replayed.sent) return;
      this.run.status = statuses.stopped;
      this.run.stop = { reason: limits.records_changed_reason, detail: texts.records_changed };
    }
    else if (record.status === running) this.run.status = running;
    else if (record.status === statuses.needs_confirmation) {
      if (repeatsPerRecord(this.run.plan)) this.run.status = running;
      else {
        this.run.status = statuses.paused;
        this.run.stop = { reason: limits.restarted_reason, detail: texts.restarted_confirmation };
      }
    } else {
      this.run.status = record.status as RunState["status"];
      if (stop !== undefined) this.run.stop = stop;
      if (record.status === statuses.needs_answer && !this.run.questions.length) this.run.questions = (record.questions ?? []) as unknown as RunState["questions"];
    }
  }
}
