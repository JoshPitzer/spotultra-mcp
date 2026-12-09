import type { RunView, RunItemView, SelectionItem } from "./state.js";
import { inputOf, resultItem, runsOnce } from "./run-facts.js";
import { KEYS, catalogConfig, executionConfig, type FileSet, type RecordRequirement } from "@spotultra/server-core";
import { bindings, roles, type PlanSet, type PlanInput, type PlanStep } from "../planning/execution-contract.js";
import { memberValue } from "./match.js";
import type { RunState, Selection, StepResult } from "./types.js";

const invoked = executionConfig.invoke.statuses;
const effects = catalogConfig.effects;
const passable: readonly string[] = [invoked.failed, invoked.refused];
const ending: readonly string[] = [invoked.accepted];

export function executionAccepted(record: unknown, records: string, requirement: RecordRequirement, taken: boolean): boolean {
  const held = requirement[KEYS.values].some((value) => value === memberValue(record, records, requirement[KEYS.member]));
  return held === taken;
}

export function executionInput(run: Pick<RunView, "plan">, ref: string): PlanInput | undefined {
  return inputOf(run, ref);
}

export function executionHeld(run: Pick<RunView, "items" | "once" | "plan">, item: RunItemView | undefined, key: string): Readonly<StepResult> | undefined {
  return resultItem(run, item, key)?.steps.get(key);
}

export function executionGoals(run: Pick<RunView, "plan">): PlanStep[] {
  return run.plan.steps.filter((step) => step.role === roles.goal);
}

export function executionPassed(run: Pick<RunView, "on_failure">, result: StepResult | undefined): boolean {
  return run.on_failure !== undefined && result !== undefined && passable.includes(result.outcome);
}

export function executionFailedRecord(run: Pick<RunView, "on_failure">, item: RunItemView): boolean {
  return [...item.steps.values()].some((result) => executionPassed(run, result));
}

export function executionSettled(run: Pick<RunView, never>, result: StepResult | undefined): boolean {
  return result !== undefined && (result.outcome === invoked.completed || ending.includes(result.outcome));
}

export function executionScopes(run: Pick<RunView, "plan">): readonly PlanSet[] {
  return run.plan.sets ?? (run.plan.set ? [run.plan.set] : []);
}

export function executionOrderedScopes(run: Pick<RunView, "plan">): boolean {
  const goals = executionGoals(run);
  const first = goals.findIndex((goal) => !runsOnce(run, goal.key));
  return run.plan.sets !== undefined || run.plan.set?.fills === true && goals.length > 1 || goals.some((goal, index) => index > first && runsOnce(run, goal.key));
}

export function executionStagedScopes(run: Pick<RunView, "plan">): boolean {
  return executionScopes(run).some((scope) => scope.after?.length);
}

export function executionFileSet(run: Pick<RunView, "plan">): FileSet | undefined {
  const set = run.plan.set;
  if (run.plan.sets !== undefined || set?.outer !== undefined || executionOrderedScopes(run)) return undefined;
  const binding = set === undefined ? undefined : executionInput(run, set.ref)?.binding;
  return binding?.kind === bindings.set ? binding.files : undefined;
}

export function executionTracksRecordSelection(run: Pick<RunView, "plan">): boolean {
  return run.plan.set !== undefined && executionFileSet(run) === undefined && executionGoals(run).some((goal) => goal.effect === effects.write);
}

export function executionSelections(run: Pick<RunState, "selections">, step: PlanStep, item?: SelectionItem): Map<string, Selection> {
  return step.repeat !== undefined && item !== undefined ? item.selections ??= new Map() : run.selections;
}
