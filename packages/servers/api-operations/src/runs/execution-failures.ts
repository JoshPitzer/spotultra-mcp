import { RunStop } from "./run-errors.js";
import { interleave, isObject, pattern, type InvocationOutcome, type JsonObject } from "@spotultra/server-core";
import { runsConfig } from "./config.js";

const { limits, members, texts } = runsConfig;
const messageEnd = pattern(limits.message_end);
const errorMembers = members.error;

function composeCode(error: Readonly<Record<string, unknown>>): string {
  const { [errorMembers.code]: code, [errorMembers.message]: message, ...rest } = error;
  const details = Object.entries(rest).filter(([, value]) => typeof value === "string" || typeof value === "number").map(([key, value]) => interleave(texts.compose_detail, [key, String(value)]));
  const answered = interleave(texts.compose_code, [String(code ?? texts.no_code), details.length ? interleave(texts.compose_details, [details.join(texts.list_separator)]) : ""]);
  return typeof message === "string" ? [answered, message].join(texts.sentence_separator) : answered;
}

export function executionViolationsSay(error: Readonly<Record<string, unknown>>): string {
  const says: Readonly<Record<string, readonly string[]>> = texts.compose_violations;
  const bounds: Readonly<Record<string, string>> = texts.compose_bounds;
  const violations = Array.isArray(error.violations) ? error.violations.filter(isObject) : [];
  const refusals = Array.isArray(error.refusals) ? error.refusals.filter(isObject) : [];
  if (!violations.length && refusals.length) return refusals.map((refusal) => refusal.value === undefined ? interleave(texts.compose_misplaced, [String(refusal.member), String(refusal.correction)]) : interleave(texts.compose_refusal, [String(refusal.member), String(refusal.value), String(refusal.correction)])).join(texts.sentence_separator);
  if (!violations.length) return composeCode(error);
  return violations.map((violation) => {
    const known = says[String(violation.code)];
    const bound = typeof violation.bound === "string" ? bounds[violation.bound] ?? violation.bound : Array.isArray(violation.members) ? violation.members.map(String).join(texts.list_separator) : "";
    const input = String(violation.path ?? violation.key ?? "");
    return known === undefined ? interleave(says.other!, [input, String(violation.code)]) : interleave(known, [input, bound]);
  }).join(texts.sentence_separator);
}

export function shownCode(error: Readonly<Record<string, unknown>> | undefined): string | undefined {
  const errorCode = error?.[errorMembers.error_code];
  const plainCode = error?.[errorMembers.code];
  return typeof errorCode === "string" || typeof errorCode === "number" ? String(errorCode) : typeof plainCode === "string" ? plainCode : undefined;
}

export function statedCode(error: Readonly<Record<string, unknown>> | undefined): string | undefined {
  const code = error?.[errorMembers.error_code] ?? error?.[errorMembers.code];
  return typeof code === "string" ? code : undefined;
}

export function executionStepName(step: string, record: string): string {
  return record.length ? interleave(texts.step_item, [step, record]) : step;
}

export function executionForRecord(record: string): string {
  return record.length ? interleave(texts.compose_for_record, [record]) : "";
}

function executionAnswer(operation: string, outcome: InvocationOutcome, error: Readonly<Record<string, unknown>>): { readonly facts: JsonObject; readonly http: string; readonly code: string; readonly message: string } {
  const stated = error[errorMembers.http_status];
  const httpStatus = typeof stated === "number" ? stated : outcome.http_status;
  const code = shownCode(error);
  const said = [error[errorMembers.error_message], error[errorMembers.reason], error[errorMembers.message]].find((value): value is string => typeof value === "string" && value.length > 0);
  return {
    facts: { operation, ...(httpStatus === undefined ? {} : { http_status: httpStatus }), ...(code === undefined ? {} : { error_code: code }), ...(said === undefined ? {} : { message: said }) },
    http: httpStatus === undefined ? texts.unknown_status : String(httpStatus), code: code ?? texts.no_code, message: said === undefined ? "" : interleave(texts.message_part, [said.replace(messageEnd, "")]),
  };
}

export function executionStepSays(where: string, operation: string, outcome: InvocationOutcome): string {
  if (outcome.error === undefined) return where;
  const answer = executionAnswer(operation, outcome, outcome.error);
  return answer.facts[errorMembers.http_status] === undefined ? interleave(texts.step_not_sent, [where, answer.code, answer.message]) : interleave(texts.step_failed, [where, answer.http, answer.code, answer.message]);
}

export function executionFailure(operation: string, outcome: InvocationOutcome): RunStop {
  const answer = executionAnswer(operation, outcome, outcome.error ?? {});
  return new RunStop(outcome.status, interleave(texts.read_failed, [operation, answer.http, answer.code, answer.message]), undefined, outcome, { ...answer.facts, resumable: false });
}
