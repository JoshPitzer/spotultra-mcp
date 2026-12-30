import type { InvocationContext } from "../ports/index.js";
import { lifecycleConfig } from "../lifecycle/config.js";
import { requestsConfig } from "../requests/config.js";
import { shared } from "../shared/config.js";
import { canonicalJson, isObject } from "../shared/json.js";
import { digestHex } from "../shared/digest.js";
import { executionConfig } from "./config.js";
import { OperationExecutorError } from "./errors.js";
import type { TransportObservation } from "./transport.js";

const settings = executionConfig.invoke;

export interface WriteAttempt {
  readonly token: string;
  readonly active: boolean;
  readonly correlation?: string;
}

export interface UncertainWrites {
  get(context: InvocationContext, key: string): WriteAttempt | undefined;
  begin(context: InvocationContext, key: string, approval?: string): string;
  settle(context: InvocationContext, key: string, token: string, uncertain: boolean, correlation?: string): void;
  resolved(context: InvocationContext, key: string, token: string): void;
  close(): void;
}

export function requestDigest(display: unknown): string {
  return digestHex(JSON.stringify(display));
}

export function writeKey(operation: string, display: unknown): string {
  if (isObject(display) && isObject(display.body) && display.body.kind === requestsConfig.binary.preview_kinds.multipart_file && isObject(display.headers)) {
    const header = shared.http.outgoing_headers.content_type;
    const contentType = display.headers[header];
    if (typeof contentType === "string") {
      const media = contentType.split(requestsConfig.binary.multipart.boundary_parameter)[0];
      return digestHex(canonicalJson([operation, { ...display, headers: { ...display.headers, [header]: media } }]));
    }
  }
  return digestHex(canonicalJson([operation, display]));
}

export function uncertainStatus(status: number): boolean {
  return status >= settings.server_error_minimum || status === settings.timeout_status;
}

export function refusedStatus(status: number): boolean {
  return status > shared.http.success_status.maximum && !uncertainStatus(status);
}

export function uncertainOutcome(write: boolean, observation: TransportObservation, details: Readonly<Record<string, unknown>>): boolean {
  if (!write || !observation.write_attempted || observation.successful_write_response || observation.earlier_write_verified === true) return false;
  if (details.outcome_uncertain === true) return true;
  const status = observation.write_response_status ?? details.http_status;
  if (status === lifecycleConfig.timing.throttled_status) return false;
  return typeof status !== "number" || uncertainStatus(status);
}

export function appliedWrite(observation: TransportObservation, details: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
  if (observation.earlier_write_verified) return { earlier_write_verified: true, message: settings.verified_message };
  if (!observation.successful_write_response) return {};
  const status = typeof details.http_status === "number" ? details.http_status : observation.last_status;
  return { ...(status === undefined ? {} : { http_status: status }), message: settings.applied_message };
}

export function followedWrite(observation: TransportObservation, write: boolean): void {
  if (write) observation.successful_write_response = true;
}

export function decision(attempt: WriteAttempt): { message: string; retry_confirmation?: string; retry_question?: string } {
  return attempt.active ? { message: settings.active_message } : {
    message: settings.uncertain_message, retry_confirmation: attempt.token, retry_question: settings.retry_question,
  };
}

export function checkApproval(attempt: WriteAttempt | undefined, approval?: unknown): void {
  if (attempt && (attempt.active || attempt.token !== approval)) throw new OperationExecutorError(executionConfig.codes.write_outcome_uncertain, decision(attempt));
  if (!attempt && approval !== undefined) throw new OperationExecutorError(executionConfig.codes.retry_confirmation_invalid);
}
