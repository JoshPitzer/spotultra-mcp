import type { RunProgressState, ProgressItem, RecoveryCapability } from "./state.js";
import { canonicalJson, catalogConfig, executionConfig } from "@spotultra/server-core";
import { failing } from "./codes.js";
import { relocatedItem, progressPlace, targetScope, runItems, runsOnce, planScopes, planStep } from "./run-facts.js";
import { RunStop } from "./run-errors.js";
import { runsConfig } from "./config.js";
import type { ProgressLine } from "./persistence-contracts.js";
import { settledResult, type Replayed } from "./replay.js";
import type { Restored } from "./recovery-contracts.js";
import type { RunnerDependencies } from "./runner-types.js";
import { inventoriedFiles } from "./file-inventory.js";
import type { RunSelection } from "./execution-selection.js";
import type { RunItems } from "./execution-items.js";
import { executionStepName } from "./execution-failures.js";
import { executionGoals, executionPassed, executionStagedScopes, executionFileSet } from "./execution-facts.js";
import { executionWorkBudget } from "./execution-interruption.js";


const { codes, limits, texts } = runsConfig;
const statuses = codes.statuses;
const invoked = executionConfig.invoke.statuses;
const effects = catalogConfig.effects;

export class RunRecovery {
  constructor(private readonly deps: Pick<RunnerDependencies, "invoker">, private readonly run: RecoveryCapability, private readonly progress: Pick<RunProgressState, "items" | "once" | "setItems" | "file" | "item">, private readonly signal: AbortSignal, private readonly selection: Pick<RunSelection, "remember" | "resolve">, private readonly items: Pick<RunItems, "buildItems" | "loadScope" | "scopeReady">) {}

  async restoreProgress(replayed: Replayed): Promise<void> {
    await this.selection.resolve();
    const named = executionFileSet(this.run);
    if (named !== undefined) await inventoriedFiles(this.run, this.progress, this.deps.invoker, (ref, selection) => this.selection.remember(ref, selection), named, executionGoals(this.run), () => executionWorkBudget(this.signal));
    else if (this.run.items === undefined) this.progress.setItems(executionStagedScopes(this.run) ? [] : await this.items.buildItems());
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
      for (const scope of planScopes(this.run)) {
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
    for (const item of runItems(this.run)) {
      for (const [key, result] of item.steps) {
        if (planStep(this.run, key)?.effect !== effects.write) continue;
        if (result.outcome === invoked.uncertain) return { restored: true, status: statuses.stopped, stop: { reason: limits.uncertain_reason, detail: texts.uncertain_restart } };
        if (failing.includes(result.outcome) && !(executionPassed(this.run, result) && !runsOnce(this.run, key))) return { restored: true, status: statuses.failed, stop: { reason: result.outcome, detail: executionStepName(key, item.name) } };
      }
    }
    return { restored: true };
  }
}
