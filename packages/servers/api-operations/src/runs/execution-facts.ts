import type { RunView, RunItemView } from "./state.js";
import { ending, passable } from "./codes.js";
import { inputOf, planScopes, readOnly, resultItem, runsOnce } from "./run-facts.js";
import { KEYS, executionConfig, type FileSet, type RecordRequirement, type RecordRules } from "@spotultra/server-core";
import { bindings, roles, type PlanInput, type PlanStep } from "../planning/execution-contract.js";
import { memberValue } from "./match.js";
import type { StepResult } from "./types.js";
import { runsConfig } from "./config.js";

const invoked = executionConfig.invoke.statuses;
const gone: readonly number[] = runsConfig.limits.parent_gone.http_statuses;

export function executionAccepted(record: unknown, records: string, requirement: RecordRequirement, taken: boolean): boolean {
  const held = requirement[KEYS.values].some((value) => value === memberValue(record, records, requirement[KEYS.member]));
  return held === taken;
}

export function executionRequirements(rules: RecordRules | undefined): readonly (readonly [boolean, RecordRequirement])[] {
  return [...(rules?.[KEYS.requires] ?? []).map((entry) => [true, entry] as const), ...(rules?.[KEYS.excludes] ?? []).map((entry) => [false, entry] as const)];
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

export function executionGone(run: Pick<RunView, "plan">, status: string, httpStatus: number | undefined): boolean {
  return passable.includes(status) && httpStatus !== undefined && gone.includes(httpStatus) && planScopes(run).length > 0 && readOnly(run);
}

export function executionPassed(run: Pick<RunView, "on_failure" | "plan">, result: StepResult | undefined): boolean {
  return result !== undefined && passable.includes(result.outcome) && (run.on_failure !== undefined || executionGone(run, result.outcome, result.http_status));
}

export function executionFailedRecord(run: Pick<RunView, "on_failure" | "plan">, item: RunItemView): boolean {
  return [...item.steps.values()].some((result) => executionPassed(run, result));
}

export function executionSettled(result: StepResult | undefined): boolean {
  return result !== undefined && (result.outcome === invoked.completed || ending.includes(result.outcome));
}

export function executionOrderedScopes(run: Pick<RunView, "plan">): boolean {
  const goals = executionGoals(run);
  const first = goals.findIndex((goal) => !runsOnce(run, goal.key));
  return run.plan.sets !== undefined || run.plan.set?.fills === true && goals.length > 1 || goals.some((goal, index) => index > first && runsOnce(run, goal.key));
}

export function executionStagedScopes(run: Pick<RunView, "plan">): boolean {
  return planScopes(run).some((scope) => scope.after?.length);
}

export function executionFileSet(run: Pick<RunView, "plan">): FileSet | undefined {
  const set = run.plan.set;
  if (run.plan.sets !== undefined || set?.outer !== undefined || executionOrderedScopes(run)) return undefined;
  const binding = set === undefined ? undefined : executionInput(run, set.ref)?.binding;
  return binding?.kind === bindings.set ? binding.files : undefined;
}

export function executionTracksRecordSelection(run: Pick<RunView, "plan">): boolean {
  return run.plan.set !== undefined && executionFileSet(run) === undefined && !readOnly(run);
}
