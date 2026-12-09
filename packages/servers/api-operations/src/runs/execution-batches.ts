import type { RunLifecycle } from "./lifecycle.js";
import type { RunProgressState, ProgressItem, RunCapability, StateView, StageProgress } from "./state.js";
import { appliesToItem, runsOnce } from "./run-facts.js";
import { RunStop } from "./run-errors.js";
import { catalogConfig, executionConfig, interleave, shared, type FileSet } from "@spotultra/server-core";
import type { PlanStep } from "../planning/index.js";
import { runsConfig } from "./config.js";
import type { FileRun, RecordRun, ReviewedStage } from "./types.js";
import { planningConfig } from "../planning/config.js";
import type { RunnerDependencies } from "./runner-types.js";
import { RunReview } from "./review.js";
import { inventoryFiles, fileStage, batchEnd } from "./file-inventory.js";
import type { RunSelection } from "./execution-selection.js";
import type { RunItems } from "./execution-items.js";
import type { RunDispatch } from "./execution-dispatch.js";
import { executionHeld, executionGoals, executionFailedRecord, executionSettled, executionScopes, executionOrderedScopes, executionStagedScopes, executionWorkBudget, executionFirstLine } from "./execution-facts.js";

const { codes, limits, members, texts } = runsConfig;
const statuses = codes.statuses;
const stops = codes.stop_reasons;
const phases = codes.phases;
const errorMembers = members.error;
const invoked = executionConfig.invoke.statuses;
const effects = catalogConfig.effects;
const refSeparator = planningConfig.refs.separator;
const ending: readonly string[] = [invoked.accepted];

export class RunBatches {
  constructor(private readonly deps: Pick<RunnerDependencies, "invoker">, private readonly run: RunCapability<never>, private readonly progress: Pick<RunProgressState, "items" | "once" | "record" | "replaceRecord" | "file" | "setItems">, private readonly lifecycle: Pick<RunLifecycle, "status" | "stop">, private readonly signal: AbortSignal, private readonly items: RunItems, private readonly selection: RunSelection, private readonly dispatch: RunDispatch, private readonly review: RunReview) {}

  async walkFiles(named: FileSet): Promise<void> {
    const files = fileStage(this.progress, this.deps.invoker, named);
    if (files.phase === phases.inventory) await inventoryFiles(this.run, this.progress, (ref, selection) => this.selection.remember(ref, selection), files, named, executionGoals(this.run), () => executionWorkBudget(this.signal));
    const items = this.progress.items()!;
    const goals = executionGoals(this.run);
    const once = this.run.plan.set?.once?.length && items.length ? this.progress.once() : undefined;
    this.lifecycle.status(statuses.paused);
    this.dispatch.nextWriteAt = files.nextWriteAt;
    try {
      if (once !== undefined && !files.onceDone) {
        executionWorkBudget(this.signal);
        const stalled = await this.dispatch.walkRange(goals, [once], once, files);
        if (stalled === undefined) return;
        if (files.phase === phases.review && files.reviewed.length) { this.review.confirmReviewed(files); return; }
        if (files.phase === phases.send) this.assertStageConsumed(files, once, goals, true);
        if (stalled || goals.some((goal) => runsOnce(this.run, goal.key) && !executionSettled(this.run, executionHeld(this.run, once, goal.key)))) {
          if (files.phase === phases.send) { this.review.resetFile(files); throw new RunStop(limits.paused_reason, texts.budget_pause); }
          this.finishWalk(goals, items, true);
          return;
        }
        this.review.resetFile(files);
        files.onceDone = true;
      }
      while (files.cursor < items.length) {
        if (files.batchEnd <= files.cursor) files.batchEnd = batchEnd(items, files.cursor, goals.filter((goal) => !runsOnce(this.run, goal.key)).length);
        while (files.cursor < files.batchEnd) {
          executionWorkBudget(this.signal);
          const item = items[files.cursor]!;
          const stalled = await this.dispatch.walkRange(goals, [item], once, files);
          if (stalled === undefined) return;
          if (files.phase === phases.send) {
            this.assertStageConsumed(files, item, goals, false);
            if (!stalled) this.compactFileResult(item);
          }
          files.cursor += 1;
        }
      }
      if (files.phase === phases.review) {
        if (files.reviewed.length) { this.review.confirmReviewed(files); return; }
        this.finishWalk(goals, items, true);
        return;
      }
      if (files.approved.size) throw new RunStop(stops.compose_refused, executionConfig.files.messages.changed);
      if (items.every((item) => goals.every((goal) => !appliesToItem(goal, item) || executionSettled(this.run, executionHeld(this.run, item, goal.key))) || executionFailedRecord(this.run, item))) {
        this.finishWalk(goals, items, false);
        this.review.clearApproved(files);
        return;
      }
      this.review.resetFile(files);
      throw new RunStop(limits.paused_reason, texts.budget_pause);
    } finally {
      files.nextWriteAt = this.dispatch.nextWriteAt;
      this.clearStoppedFileStage(files);
    }
  }

  async walkRecords(items: readonly ProgressItem[]): Promise<void> {
    if (executionOrderedScopes(this.run)) return this.walkOrderedRecords(items);
    const stage = this.progress.record(() => this.review.recordStage(items));
    const goals = executionGoals(this.run);
    const once = this.run.plan.set?.once?.length && items.some((item) => item.withheld === undefined) ? this.progress.once() : undefined;
    this.lifecycle.status(statuses.paused);
    this.dispatch.nextWriteAt = stage.nextWriteAt;
    try {
      for (;;) {
        const onceStage = once !== undefined && !stage.onceDone;
        const current = onceStage ? [once!] : items;
        while (stage.cursor < current.length) {
          executionWorkBudget(this.signal);
          const item = current[stage.cursor]!;
          try {
            if (await this.dispatch.walkRange(goals, [item], once, stage) === undefined) return;
            if (stage.phase === phases.send) {
              this.assertStageConsumed(stage, item, goals, onceStage);
              if (!onceStage && (executionFailedRecord(this.run, item) || goals.every((goal) => !appliesToItem(goal, item) || executionSettled(this.run, executionHeld(this.run, item, goal.key))))) {
                for (const result of item.steps.values()) {
                  delete result.body;
                  delete result.headers;
                }
              }
            }
          } finally { if (!onceStage) stage.progress.changed(item); }
          stage.cursor += 1;
        }
        this.selection.ownSelections(goals, onceStage ? current : once === undefined ? items : [once, ...items]);
        if (stage.phase === phases.review && stage.reviewed.length) { this.review.confirmReviewed(stage); return; }
        if (onceStage) {
          const complete = goals.every((goal) => !runsOnce(this.run, goal.key) || executionSettled(this.run, executionHeld(this.run, once, goal.key)));
          if (complete || stage.phase === phases.send) {
            this.review.reset(stage);
            stage.onceDone = complete;
            continue;
          }
        } else if (stage.phase === phases.send && items.some((item) => item.withheld === undefined && !executionFailedRecord(this.run, item) && goals.some((goal) => appliesToItem(goal, item) && !executionSettled(this.run, executionHeld(this.run, item, goal.key))))) {
          this.review.reset(stage);
          continue;
        }
        this.finishWalk(goals, items, true);
        this.review.clearApproved(stage);
        return;
      }
    } finally {
      stage.nextWriteAt = this.dispatch.nextWriteAt;
      this.clearStoppedStage(stage);
    }
  }

  async walkOrderedRecords(items: readonly ProgressItem[]): Promise<void> {
    let stage = this.progress.record(() => this.review.recordStage(items));
    const goals = executionGoals(this.run);
    const once = this.run.plan.set?.once?.length ? this.progress.once() : undefined;
    this.lifecycle.status(statuses.paused);
    this.dispatch.nextWriteAt = stage.nextWriteAt;
    try {
      for (;;) {
        let stalled = false;
        for (const goal of goals) {
          if (stage.phase === phases.review && !stage.reviewed.length) {
            for (const ready of executionScopes(this.run).filter((candidate) => !this.run.loadedScopes?.has(candidate.ref) && this.items.afterReadsOnly(candidate) && this.items.scopeReady(candidate))) {
              await this.items.loadScope(ready);
              stage = this.progress.replaceRecord(this.review.recordStage(items));
            }
          }
          const scope = executionStagedScopes(this.run) ? executionScopes(this.run).find((candidate) => candidate.ref === goal.repeat) : undefined;
          if (scope && !this.run.loadedScopes?.has(scope.ref)) {
            if (stage.phase === phases.review && stage.reviewed.length) break;
            if (!this.items.scopeReady(scope)) throw new RunStop(stops.handed_value_missing, texts.not_sent, undefined, undefined, { selection: scope.ref, after: [...scope.after ?? []] });
            await this.items.loadScope(scope);
            stage = this.progress.replaceRecord(this.review.recordStage(items));
          }
          if (goal.effect === effects.read && stage.phase === phases.review && stage.reviewed.length) break;
          const due = runsOnce(this.run, goal.key) ? once === undefined ? [] : [once] : items.filter((item) => appliesToItem(goal, item));
          for (const item of due) {
            executionWorkBudget(this.signal);
            const waiting = await this.dispatch.walkRange(goals, [item], once, stage, goal);
            if (waiting === undefined) return;
            stalled ||= waiting;
            if (stage.phase === phases.send) this.assertStageConsumed(stage, item, [goal], item === once);
            if (item !== once) stage.progress.changed(item);
          }
          this.selection.ownSelections([goal], due);
          if (stalled) break;
        }
        if (stage.phase === phases.review && stage.reviewed.length) { this.review.confirmReviewed(stage); return; }
        const remaining = goals.some((goal) => runsOnce(this.run, goal.key)
          ? !executionSettled(this.run, executionHeld(this.run, once, goal.key))
          : items.some((item) => appliesToItem(goal, item) && item.withheld === undefined && !executionFailedRecord(this.run, item) && !executionSettled(this.run, executionHeld(this.run, item, goal.key))));
        if (stage.phase === phases.send && remaining) { this.review.reset(stage); continue; }
        this.finishWalk(goals, items, stalled);
        this.review.clearApproved(stage);
        return;
      }
    } finally {
      stage.nextWriteAt = this.dispatch.nextWriteAt;
      this.clearStoppedStage(stage);
    }
  }

  private clearStoppedStage(stage: StageProgress<RecordRun>): void {
    if (this.run.status === statuses.failed || this.run.status === statuses.stopped) this.review.reset(stage);
  }

  private clearStoppedFileStage(files: StageProgress<FileRun>): void {
    if (this.run.status === statuses.failed || this.run.status === statuses.stopped) this.review.resetFile(files);
  }

  private assertStageConsumed(files: StateView<ReviewedStage>, item: ProgressItem, goals: readonly PlanStep[], once: boolean): void {
    for (const goal of goals) {
      if (runsOnce(this.run, goal.key) === once && files.approved.has(goal.key + refSeparator + String(item.index))) throw this.review.changedReview(goal.key, item);
    }
  }

  private compactFileResult(item: ProgressItem): void {
    for (const result of item.steps.values()) {
      delete result.body;
      delete result.headers;
      delete result.records;
      if (result.result !== undefined && Buffer.byteLength(JSON.stringify(result.result)) > limits.file_batch.result_bytes) result.result = { result_omitted: true };
      if (result.error !== undefined && Buffer.byteLength(JSON.stringify(result.error)) > limits.file_batch.result_bytes) {
        const error = result.error;
        const message = error[errorMembers.message];
        const detail = error[errorMembers.detail];
        result.error = { [errorMembers.code]: error[errorMembers.code], [errorMembers.error_code]: error[errorMembers.error_code], ...(typeof message === "string" ? { [errorMembers.message]: executionFirstLine(message) } : {}), ...(typeof detail === "string" ? { [errorMembers.detail]: executionFirstLine(detail) } : {}) };
      }
    }
  }

  async walk(): Promise<void> {
    const goals = executionGoals(this.run);
    const items = this.progress.items()!;
    const once = this.run.plan.set?.once?.length && items.some((item) => item.withheld === undefined) ? this.progress.once() : undefined;
    if (executionOrderedScopes(this.run)) {
      const shared = this.run.plan.set?.once?.length ? this.progress.once() : undefined;
      let stalled = false;
      for (const goal of goals) {
        const due = runsOnce(this.run, goal.key) ? shared === undefined ? [] : [shared] : items.filter((item) => appliesToItem(goal, item));
        const waiting = await this.dispatch.walkRange(goals, due, shared, undefined, goal);
        if (waiting === undefined) return;
        stalled ||= waiting;
        this.selection.ownSelections([goal], due);
        if (stalled) break;
      }
      this.finishWalk(goals, items, stalled);
      return;
    }
    const stalled = await this.dispatch.walkRange(goals, once === undefined ? items : [once, ...items], once);
    if (stalled === undefined) return;
    this.selection.ownSelections(goals, once === undefined ? items : [once, ...items]);
    this.finishWalk(goals, items, stalled);
  }

  private finishWalk(goals: readonly PlanStep[], items: readonly ProgressItem[], stalled: boolean): void {
    const active = items.filter((item) => item.withheld === undefined);
    if (this.run.withheld.length && active.length === 0) {
      this.lifecycle.status(statuses.stopped);
      this.lifecycle.stop({ reason: stops.in_kind_only, detail: interleave(texts.withheld_all, [String(this.run.withheld.length)]) });
      return;
    }
    const done = active.every((item) => goals.every((goal) => !appliesToItem(goal, item) || executionSettled(this.run, executionHeld(this.run, item, goal.key)))) && goals.filter((goal) => runsOnce(this.run, goal.key)).every((goal) => executionSettled(this.run, executionHeld(this.run, this.run.once, goal.key)));
    const failed = active.filter((item) => executionFailedRecord(this.run, item));
    if (!done && failed.length) {
      this.lifecycle.status(statuses.failed);
      this.lifecycle.stop({ reason: stops.records_failed, detail: interleave(texts.records_failed, [String(failed.length), String(active.length)]) });
      return;
    }
    this.lifecycle.status(done ? statuses.completed : statuses.stopped);
    const unfollowed = active.filter((item) => goals.some((goal) => ending.includes(executionHeld(this.run, item, goal.key)?.outcome ?? "")) && !goals.every((goal) => !appliesToItem(goal, item) || executionSettled(this.run, executionHeld(this.run, item, goal.key))));
    if (!done && unfollowed.length) this.lifecycle.stop({ reason: stops.steps_after_accepted, detail: interleave(texts.steps_after_accepted, [String(unfollowed.length), String(active.length)]) });
    else if (!done && stalled) this.lifecycle.stop({ reason: stops.stalled, detail: texts.not_sent });
  }
}
