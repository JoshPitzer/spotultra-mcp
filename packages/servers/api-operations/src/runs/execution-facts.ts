import { inputOf, resultItem, runsOnce, planStep } from "./run-facts.js";
import { RunStop, Cancelled } from "./run-errors.js";
import { KEYS, catalogConfig, executionConfig, interleave, isObject, pattern, type FileSet, type InvocationOutcome, type JsonObject, type RecordRequirement } from "@spotultra/server-core";
import { bindings, roles, type PlanSet, type PlanInput, type PlanStep } from "../planning/index.js";
import { runsConfig } from "./config.js";
import { memberValue } from "./match.js";
import type { RunItem, RunState, Selection, StepResult } from "./types.js";

const { limits, members, texts } = runsConfig;
const messageEnd = pattern(limits.message_end);

const errorMembers = members.error;
const invoked = executionConfig.invoke.statuses;
const effects = catalogConfig.effects;
const signInCodes: readonly string[] = [executionConfig.codes.delegated_identity_unavailable];
const passable: readonly string[] = [invoked.failed, invoked.refused];
const ending: readonly string[] = [invoked.accepted];

export function executionFirstLine(message: string): string {
  const line = message.split(pattern(limits.line_break))[0]!.replace(messageEnd, "");
  return line.length > limits.max_message_length ? line.slice(0, limits.max_message_length) + texts.message_cut : line;
}

export function executionAccepted(record: unknown, records: string, requirement: RecordRequirement, taken: boolean): boolean {
  const held = requirement[KEYS.values].some((value) => value === memberValue(record, records, requirement[KEYS.member]));
  return held === taken;
}

export function executionInput(run: RunState, ref: string): PlanInput | undefined {
  return inputOf(run, ref);
}

export function executionHeld(run: RunState, item: RunItem | undefined, key: string): StepResult | undefined {
  return resultItem(run, item, key)?.steps.get(key);
}

export function executionGoals(run: RunState): PlanStep[] {
  return run.plan.steps.filter((step) => step.role === roles.goal);
}

export function executionPassed(run: RunState, result: StepResult | undefined): boolean {
  return run.on_failure !== undefined && result !== undefined && passable.includes(result.outcome);
}

export function executionFailedRecord(run: RunState, item: RunItem): boolean {
  return [...item.steps.values()].some((result) => executionPassed(run, result));
}

export function executionSettled(run: RunState, result: StepResult | undefined): boolean {
  return result !== undefined && (result.outcome === invoked.completed || ending.includes(result.outcome));
}

export function executionScopes(run: RunState): readonly PlanSet[] {
  return run.plan.sets ?? (run.plan.set ? [run.plan.set] : []);
}

export function executionOrderedScopes(run: RunState): boolean {
  const goals = executionGoals(run);
  const first = goals.findIndex((goal) => !runsOnce(run, goal.key));
  return run.plan.sets !== undefined || run.plan.set?.fills === true && goals.length > 1 || goals.some((goal, index) => index > first && runsOnce(run, goal.key));
}

export function executionStagedScopes(run: RunState): boolean {
  return executionScopes(run).some((scope) => scope.after?.length);
}

export function executionFileSet(run: RunState): FileSet | undefined {
  const set = run.plan.set;
  if (run.plan.sets !== undefined || set?.outer !== undefined || executionOrderedScopes(run)) return undefined;
  const binding = set === undefined ? undefined : executionInput(run, set.ref)?.binding;
  return binding?.kind === bindings.set ? binding.files : undefined;
}

export function executionTracksRecordSelection(run: RunState): boolean {
  return run.plan.set !== undefined && executionFileSet(run) === undefined && executionGoals(run).some((goal) => goal.effect === effects.write);
}

export function executionSelections(run: RunState, step: PlanStep, item?: RunItem): Map<string, Selection> {
  return step.repeat !== undefined && item !== undefined ? item.selections ??= new Map() : run.selections;
}

export function executionSelectedAt(run: RunState, ref: string, item?: RunItem): Selection | undefined {
  const step = planStep(run, ref);
  return step === undefined ? run.selections.get(ref) : executionSelections(run, step, item).get(ref);
}

export function executionInterrupted(signal: AbortSignal): RunStop {
  return signal.reason instanceof Cancelled ? new RunStop(limits.cancelled_reason, texts.cancelled) : new RunStop(limits.paused_reason, texts.budget_pause);
}

export function executionWorkBudget(signal: AbortSignal): void {
  if (signal.aborted) throw executionInterrupted(signal);
}

export function executionUnsigned(outcome: InvocationOutcome): boolean {
  return !outcome.sent && signInCodes.includes(String(outcome.error?.[errorMembers.code]));
}

export function executionSignInPause(outcome: InvocationOutcome): RunStop {
  return new RunStop(String(outcome.error?.[errorMembers.code]), texts.sign_in_paused);
}

export function executionViolationsSay(error: Readonly<Record<string, unknown>>): string {
  const says: Readonly<Record<string, readonly string[]>> = texts.compose_violations;
  const bounds: Readonly<Record<string, string>> = texts.compose_bounds;
  const violations = Array.isArray(error.violations) ? error.violations.filter(isObject) : [];
  if (!violations.length) return interleave(texts.compose_code, [String(error[errorMembers.code] ?? texts.no_code)]);
  return violations.slice(0, limits.max_values_seen).map((violation) => {
    const known = says[String(violation.code)];
    const bound = typeof violation.bound === "string" ? bounds[violation.bound] ?? violation.bound : Array.isArray(violation.members) ? violation.members.map(String).join(texts.list_separator) : "";
    const input = String(violation.path ?? violation.key ?? "");
    return known === undefined ? interleave(says.other!, [input, String(violation.code)]) : interleave(known, [input, bound]);
  }).join(texts.sentence_separator);
}

export function executionAnswer(operation: string, outcome: InvocationOutcome, error: Readonly<Record<string, unknown>>): { readonly facts: JsonObject; readonly http: string; readonly code: string; readonly message: string } {
  const stated = error[errorMembers.http_status];
  const errorCode = error[errorMembers.error_code];
  const plainCode = error[errorMembers.code];
  const httpStatus = typeof stated === "number" ? stated : outcome.http_status;
  const code = typeof errorCode === "string" || typeof errorCode === "number" ? String(errorCode) : typeof plainCode === "string" ? plainCode : undefined;
  const said = [error[errorMembers.error_message], error[errorMembers.reason], error[errorMembers.message]].find((value): value is string => typeof value === "string" && value.length > 0);
  return {
    facts: { operation, ...(httpStatus === undefined ? {} : { http_status: httpStatus }), ...(code === undefined ? {} : { error_code: code }), ...(said === undefined ? {} : { message: said }) },
    http: httpStatus === undefined ? texts.unknown_status : String(httpStatus), code: code ?? texts.no_code, message: said === undefined ? "" : interleave(texts.message_part, [executionFirstLine(said)]),
  };
}

export function executionFailure(operation: string, outcome: InvocationOutcome): RunStop {
  const answer = executionAnswer(operation, outcome, outcome.error ?? {});
  return new RunStop(outcome.status, interleave(texts.read_failed, [operation, answer.http, answer.code, answer.message]), undefined, outcome, { ...answer.facts, resumable: false });
}
