import { shared } from "../shared/config.js";
import type { LifecycleDispatch } from "../lifecycle/index.js";
import { catalogConfig } from "../catalog/config.js";
import { writeCorrelation, recoverWrite, type RecoveryDependencies } from "./recovery.js";
import { RESPONSE_HEADER_PREFIX, RESPONSE_PREFIX } from "../shared/addresses.js";
import { contractsConfig } from "../contracts/config.js";
import type { ReconciliationRead, ReconciliationReadCandidate } from "../contracts/index.js";
import { lifecycleKinds } from "../lifecycle/support.js";
import type { InvocationContext } from "../ports/index.js";
import { executionConfig } from "./config.js";
import { OperationExecutorError } from "./errors.js";
import type { ComposedTicket } from "./state.js";
import type { TransportObservation, TransportResponse } from "./transport.js";
import { decision, uncertainOutcome, uncertainStatus, writeKey, type UncertainWrites } from "./uncertain.js";

const contracted = contractsConfig.grammar.location_target_origins.contracted;

export interface WriteGuardDependencies extends RecoveryDependencies {
  readonly uncertain: Pick<UncertainWrites, "get" | "begin" | "settle">;
}

export async function dispatchWrite(parts: WriteGuardDependencies, ticket: ComposedTicket, context: InvocationContext, observation: TransportObservation, send: () => Promise<TransportResponse>, signal?: AbortSignal): Promise<TransportResponse> {
  if (ticket.operation.entry.effect !== catalogConfig.effects.write) return send();
  const key = writeKey(ticket.operation.entry.id, ticket.request.display);
  const previous = parts.uncertain.get(context, key);
  const attempt = parts.uncertain.begin(context, key, ticket.retryConfirmation);
  let keep = previous !== undefined;
  let correlation = previous?.correlation;
  let failure: unknown;
  async function verify(id: string | undefined, status?: number) {
    const found = id ? await recoverWrite(parts, ticket, context, observation, id, signal) : undefined;
    if (!found) return undefined;
    keep = false;
    observation.earlier_write_verified = true;
    if (status !== undefined) observation.original_write_http_status = status;
    observation.verified_poll = { url: found.url, response: found.observed };
    return found.accepted;
  }
  try {
    const earlier = correlation ? await verify(correlation) : undefined;
    if (earlier) return earlier;
    let response: TransportResponse;
    try { response = await send(); }
    catch (error) {
      const details = error instanceof OperationExecutorError ? error.details : {};
      if (uncertainOutcome(true, observation, details)) {
        keep = true;
        correlation = writeCorrelation(ticket, observation.write_correlation);
        const recovered = await verify(correlation, typeof details.http_status === "number" ? details.http_status : undefined);
        if (recovered) return recovered;
      } else if (observation.successful_write_response) keep = false;
      throw error;
    }
    if (uncertainStatus(response.status)) {
      keep = true;
      correlation = writeCorrelation(ticket, observation.write_correlation);
      const recovered = await verify(correlation, response.status);
      if (recovered) return recovered;
    } else if (observation.successful_write_response) keep = false;
    return response;
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    try { parts.uncertain.settle(context, key, attempt, keep, correlation); }
    catch (error) {
      const journal = error instanceof OperationExecutorError ? error : new OperationExecutorError(executionConfig.codes.write_journal_failed);
      const original = failure instanceof OperationExecutorError ? failure : undefined;
      throw new OperationExecutorError(original?.code ?? journal.code, {
        ...journal.details, ...original?.details,
        ...(observation.write_response_status === undefined ? {} : { http_status: observation.write_response_status }),
        ...(uncertainOutcome(true, observation, original?.details ?? {}) ? { outcome_uncertain: true } : {}),
        write_journal_error: { code: journal.code, ...journal.details },
      });
    }
    if (keep) {
      const { message, ...choice } = decision({ token: attempt, active: false });
      observation.retry_decision = { ...choice, retry_guidance: message, earlier_write_uncertain: true };
    }
  }
}

export function withVerifiedPoll(dispatch: LifecycleDispatch, observation: TransportObservation): LifecycleDispatch {
  return (request, signal, intake) => {
    const poll = observation.verified_poll;
    if (poll && request.method === shared.http.methods.get && request.url === poll.url) {
      delete observation.verified_poll;
      return Promise.resolve(poll.response);
    }
    return dispatch(request, signal, intake);
  };
}

function trackedByHeaders(read: ReconciliationRead | ReconciliationReadCandidate, headers: Readonly<Record<string, string>>): boolean {
  if (!read.target || read.bindings.some((binding) => binding.from.startsWith(RESPONSE_PREFIX))) return false;
  if ("initial" in read && read.initial?.startsWith(RESPONSE_PREFIX) || "match" in read && read.match?.from.startsWith(RESPONSE_PREFIX)) return false;
  if (headers[read.target.header.toLowerCase()]) return true;
  const named = read.bindings.filter((binding) => binding.from.startsWith(RESPONSE_HEADER_PREFIX));
  return read.target.origin === contracted && named.length > 0 && named.every((binding) => !!headers[binding.from.slice(RESPONSE_HEADER_PREFIX.length).toLowerCase()]);
}

export function headerTracking(ticket: ComposedTicket) {
  return (status: number, headers: Readonly<Record<string, string>>): boolean => {
    const variant = ticket.operation.contract.responseVariants.find((candidate) => candidate.status === status);
    if (variant?.root !== null || variant.lifecycle.kind !== lifecycleKinds.accepted_with_reconciliation_read) return false;
    return (variant.lifecycle.reads ?? [variant.lifecycle.read]).some((read) => trackedByHeaders(read, headers));
  };
}
