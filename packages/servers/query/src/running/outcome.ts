import { catalogConfig, executionConfig, interleave, OperationExecutorError, refusedStatus, type JsonObject, type JsonValue, type UpstreamToolReply, type WriteOutcome } from "@spotultra/server-core";
import { errors, queryError, type QueryError } from "../shared/errors.js";
import { blockTexts } from "../tables/blocks.js";
import { tablesConfig } from "../tables/config.js";
import { languagesConfig } from "../languages/config.js";
import type { Rejection, Route } from "../languages/types.js";
import { runningConfig } from "./config.js";

const { outcomes: settings } = runningConfig;
const { reply: names } = settings;
const { arguments: argumentNames, codes, invoke } = executionConfig;
const retryMembers: readonly string[] = [names.retry_question, argumentNames.retry_confirmation, names.write_journal_error];
const { effects } = languagesConfig;

export const outcomes = invoke.write_outcomes as { readonly [outcome in WriteOutcome]: outcome };

export interface Failure {
  readonly outcome: WriteOutcome;
  readonly text: string;
  readonly details: JsonObject;
}

export function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function effectOf(route: Route): string {
  return "tool" in route ? route.tool.effect : route.operation.effect;
}

export function changes(effect: string): boolean {
  return effect !== catalogConfig.effects.read;
}

function listed(values: readonly number[], value: JsonValue | undefined): boolean {
  return typeof value === "number" && values.includes(value);
}

function rejectedText(texts: readonly string[], rejection: Rejection): boolean {
  return texts.some((text) => rejection.codes.includes(Number(rejection.text.exec(text)?.[1])));
}

export function toolOutcome(reply: UpstreamToolReply, rejection?: Rejection): WriteOutcome {
  if ("content" in reply) return !reply.is_error || rejection === undefined || rejectedText(blockTexts([...reply.content], [tablesConfig.text_member]), rejection) ? outcomes.answered : outcomes.unknown;
  if (!reply.sent) return outcomes.refused;
  const { http_status: status, protocol_code: protocol } = reply.details;
  if (rejection !== undefined && listed(rejection.codes, protocol)) return outcomes.answered;
  return typeof status === "number" && refusedStatus(status) || settings.not_run.codes.includes(reply.code) || listed(settings.not_run.protocol_codes, protocol) ? outcomes.refused : outcomes.unknown;
}

function stated(details: JsonObject, members: readonly string[]): JsonObject {
  return Object.fromEntries(members.flatMap((name) => details[name] === undefined ? [] : [[name, details[name]]]));
}

export function shownDetails(details: JsonObject, cause?: string): JsonObject {
  return { ...(cause === undefined ? {} : { [names.cause]: cause }), ...stated(details, settings.shown_details) };
}

export function retryChoice(details: JsonObject): JsonObject {
  return stated(details, retryMembers);
}

function remedied(text: string, { remedies }: Route): string {
  const remedy = remedies.find((entry) => entry.text.test(text));
  return remedy === undefined ? text : interleave(errors.remedy, [text, remedy.reason, remedy.operation.method, remedy.operation.path, remedy.operation.id]);
}

export function failureError({ outcome, text, details }: Failure, route: Route, beside?: JsonObject): QueryError {
  const effect = effectOf(route);
  if (outcome === outcomes.refused) return queryError(errors.not_run, [text], details, beside);
  if (outcome === outcomes.unknown) return queryError(changes(effect) ? errors.outcome_unknown : errors.unanswered, [text], details, beside);
  return queryError(effect === effects.undetermined ? errors.rejected_undetermined : errors.rejected, [remedied(text, route)], details, beside);
}

export function repeatError(code: string, details: JsonObject): QueryError | undefined {
  if (code === codes.retry_confirmation_invalid) return queryError(errors.confirmation_invalid);
  if (code !== codes.write_outcome_uncertain) return undefined;
  return details.retry_confirmation === undefined ? queryError(errors.still_running) : queryError(errors.earlier_unknown, [], {}, retryChoice(details));
}

export function thrownError(error: unknown, route: Route): QueryError {
  if (!(error instanceof OperationExecutorError)) return failureError({ outcome: outcomes.unknown, text: reasonOf(error), details: {} }, route);
  const details = error.details as JsonObject;
  const text = typeof details.message === "string" ? details.message : error.code;
  return repeatError(error.code, details) ?? failureError({ outcome: outcomes.refused, text, details: shownDetails(details, error.code) }, route);
}
