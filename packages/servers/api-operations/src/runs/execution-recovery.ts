import type { RunProgressState, ProgressItem, RunCapability } from "./state.js";
import { canonicalJson, catalogConfig, executionConfig, interleave } from "@spotultra/server-core";
import { relocatedItem, progressPlace, targetScope, runsOnce, planStep } from "./run-facts.js";
import { RunStop } from "./run-errors.js";
import { runsConfig } from "./config.js";
import type { ProgressLine } from "./persistence-contracts.js";
import { settledResult, type Replayed } from "./replay.js";
import type { RunState } from "./types.js";
import type { RunnerDependencies } from "./runner-types.js";
import { inventoryFiles, fileStage } from "./file-inventory.js";
import type { RunSelection } from "./execution-selection.js";
import type { RunItems } from "./execution-items.js";
import { executionGoals, executionPassed, executionScopes, executionStagedScopes, executionFileSet, executionWorkBudget } from "./execution-facts.js";

const { codes, limits, texts } = runsConfig;
const statuses = codes.statuses;
const phases = codes.phases;
const invoked = executionConfig.invoke.statuses;
const effects = catalogConfig.effects;
const passable: readonly string[] = [invoked.failed, invoked.refused];

export interface Restored {
  readonly restored: boolean;
  readonly status?: RunState["status"];
  readonly stop?: NonNullable<RunState["stop"]>;
}

export class RunRecovery {
  constructor(private readonly deps: Pick<RunnerDependencies, "invoker">, private readonly run: RunCapability<never>, private readonly progress: Pick<RunProgressState, "items" | "once" | "setItems" | "file" | "item">, private readonly signal: AbortSignal, private readonly selection: RunSelection, private readonly items: RunItems) {}

  async restoreProgress(replayed: Replayed): Promise<void> {
    await this.selection.resolve();
    const named = executionFileSet(this.run);
    if (named !== undefined) {
      const files = fileStage(this.progress, this.deps.invoker, named);
      if (files.phase === phases.inventory) await inventoryFiles(this.run, this.progress, (ref, selection) => this.selection.remember(ref, selection), files, named, executionGoals(this.run), () => executionWorkBudget(this.signal));
    } else if (this.run.items === undefined) this.progress.setItems(executionStagedScopes(this.run) ? [] : await this.items.buildItems());
    const placed = (line: ProgressLine): ProgressItem | undefined => {
      if (line.once === true) return this.progress.once();
      const at = this.progress.items()?.[line.item];
      if (!at || canonicalJson(targetScope(at) ?? null) !== canonicalJson(line.scope ?? null) || at.name !== line.name || canonicalJson(at.identity ?? null) !== canonicalJson(line.identity ?? null)) return undefined;
      const item = this.progress.item(relocatedItem(this.run, at, line));
      if (this.run.recheckTargets && progressPlace(this.run, item, line.step).target_digest !== line.target_digest) return undefined;
      return item;
    };
    const restoreResult = (line: ProgressLine): void => {
      const item = placed(line);
      if (!item) return;
      const writes = planStep(this.run, line.step)?.effect === effects.write;
      const result = settledResult(line);
      if (!writes && result.outcome !== invoked.completed) return;
      item.steps.set(line.step, writes && result.outcome === invoked.in_progress ? { ...result, outcome: invoked.uncertain, note: texts.uncertain } : result);
    };
    for (const line of replayed.results.values()) restoreResult(line);
    if (executionStagedScopes(this.run)) {
      for (const scope of executionScopes(this.run)) {
        if (!this.items.scopeReady(scope)) break;
        await this.items.loadScope(scope);
        for (const line of replayed.results.values()) restoreResult(line);
      }
    }
    const lines = [...replayed.results.values(), ...replayed.unsettled];
    if (lines.some((line) => placed(line) === undefined)) throw new RunStop(limits.records_changed_reason, texts.records_changed);
    for (const line of replayed.unsettled) placed(line)!.steps.set(line.step, { outcome: invoked.uncertain, note: texts.uncertain });
  }

  result(): Restored {
    for (const item of [...this.run.once === undefined ? [] : [this.run.once], ...this.run.items ?? []]) {
      for (const [key, result] of item.steps) {
        if (planStep(this.run, key)?.effect !== effects.write) continue;
        const where = item.name.length ? interleave(texts.step_item, [key, item.name]) : key;
        if (result.outcome === invoked.uncertain) return { restored: true, status: statuses.stopped, stop: { reason: limits.uncertain_reason, detail: texts.uncertain_restart } };
        if (passable.includes(result.outcome) && !(executionPassed(this.run, result) && !runsOnce(this.run, key))) return { restored: true, status: statuses.failed, stop: { reason: result.outcome, detail: where } };
      }
    }
    return { restored: true };
  }
}
