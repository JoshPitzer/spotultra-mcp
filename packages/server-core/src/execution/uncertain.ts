import type { InvocationContext } from "../ports/index.js";
import { digestHex } from "../shared/digest.js";
import { executionConfig } from "./config.js";
import { OperationExecutorError } from "./errors.js";
import { ownerKey } from "./tickets.js";
import type { TransportObservation } from "./transport.js";

const settings = executionConfig.invoke;

export interface UncertainWrites {
  mark(context: InvocationContext, request: string): void;
  has(context: InvocationContext, request: string): boolean;
  close(): void;
}

export function requestDigest(display: unknown): string {
  return digestHex(JSON.stringify(display));
}

export function uncertainOutcome(write: boolean, observation: TransportObservation, details: Readonly<Record<string, unknown>>): boolean {
  if (!write || observation.attempted === 0 || observation.successful_write_response) return false;
  if (details.outcome_uncertain === true) return true;
  const status = details.http_status;
  if (status === settings.throttled_status) return false;
  return typeof status !== "number" || status >= settings.server_error_minimum;
}

export function appliedWrite(observation: TransportObservation, details: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
  if (!observation.successful_write_response) return {};
  const status = typeof details.http_status === "number" ? details.http_status : observation.last_status;
  return { ...(status === undefined ? {} : { http_status: status }), message: settings.applied_message };
}

export function followedWrite(observation: TransportObservation, write: boolean): void {
  if (write) observation.successful_write_response = true;
}

export function refuseUncertain(): never {
  throw new OperationExecutorError(executionConfig.codes.write_outcome_uncertain, { message: settings.uncertain_message });
}

export function createUncertainWrites(now: () => number = Date.now): UncertainWrites {
  const entries = new Map<string, number>();
  function prune(): void {
    const time = now();
    for (const [key, expires] of entries) if (expires <= time) entries.delete(key);
    while (entries.size >= settings.max_uncertain) {
      const oldest = entries.keys().next().value;
      if (oldest === undefined) break;
      entries.delete(oldest);
    }
  }
  return Object.freeze({
    mark(context: InvocationContext, request: string): void {
      prune();
      entries.set(ownerKey(context) + request, now() + settings.uncertain_ttl_ms);
    },
    has(context: InvocationContext, request: string): boolean {
      const expires = entries.get(ownerKey(context) + request);
      return expires !== undefined && expires > now();
    },
    close(): void {
      entries.clear();
    },
  });
}
