import { RunStop, Cancelled } from "./run-errors.js";
import { executionConfig, type InvocationOutcome } from "@spotultra/server-core";
import { runsConfig } from "./config.js";

const { codes, limits, members, texts } = runsConfig;
const errorMembers = members.error;
const signInCodes: readonly string[] = [executionConfig.codes.delegated_identity_unavailable];
export const pausing: readonly string[] = [limits.paused_reason, codes.stop_reasons.returned_nothing, ...signInCodes];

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
