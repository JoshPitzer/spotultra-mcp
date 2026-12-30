import { catalogConfig } from "../../catalog/config.js";
import type { LifecycleRequest, LifecycleResult, ReconciliationTracking } from "../../lifecycle/index.js";
import type { DownloadedFile, InvocationContext } from "../../ports/index.js";
import { OperationExecutorError } from "../errors.js";
import { operationLifecycle, preconditionRequest } from "../lifecycle.js";
import { isBinaryResponse, isFinalResponse } from "../projection.js";
import { pagedInventory } from "../paged-inventory.js";
import { pagedSearch } from "../paged-search.js";
import { executionLane } from "../identity.js";
import type { ComposedTicket } from "../state.js";
import { createOperationTransport, type TransportObservation } from "../transport.js";
import type { recoverWrite } from "../recovery.js";
import { dispatchWrite, headerTracking, withVerifiedPoll } from "../write-guard.js";
import { followedWrite } from "../uncertain.js";
import { responseOverlay } from "../wire.js";
import type { ExecutorParts, SendPlan } from "./parts.js";
import { evidence, finish } from "./result.js";
import { store, type StoredResponse } from "./response-storage/index.js";
import { createPager } from "./response-storage/paging.js";
import { describeStored } from "./stored.js";

interface Continuation {
  readonly operation_id?: string;
  readonly resume?: ReconciliationTracking;
  readonly once?: boolean;
  readonly follow?: boolean;
}

async function report(parts: ExecutorParts, plan: SendPlan, status: number, result: LifecycleResult, context: InvocationContext, observation: TransportObservation, accepted: boolean, signal?: AbortSignal, pages: readonly DownloadedFile[] = [], inventoryTotal?: number): Promise<Readonly<Record<string, unknown>>> {
  let stored: StoredResponse | undefined;
  try {
    stored = await store(parts, plan, result, signal, pages);
    return await describeStored(parts, result, stored, await finish(parts, plan, status, result, context, signal, stored), context, plan.pageSearch?.received, inventoryTotal);
  } catch (error) {
    followedWrite(observation, accepted);
    if (!observation.successful_write_response || !(error instanceof OperationExecutorError)) throw error;
    throw new OperationExecutorError(error.code, { ...evidence(plan, result, stored), ...error.details });
  }
}

export async function sendRequest(parts: ExecutorParts, ticket: ComposedTicket, context: InvocationContext, observation: TransportObservation, signal?: AbortSignal) {
  const operation = ticket.operation;
  const dispatch = createOperationTransport(parts.input, context, executionLane(operation), observation, operation.entry.effect === catalogConfig.effects.write, parts.dispatcher);
  const { request: prepared, precondition } = await preconditionRequest(parts.input, parts.resolver, operation, ticket.request, ticket.request.bound_values, dispatch, signal);
  const request = ticket.request.sql_token === undefined ? prepared : { ...prepared, sql_token: ticket.request.sql_token };
  const download = (status: number): boolean => isBinaryResponse(operation.contract, status);
  const final = (status: number): boolean => isFinalResponse(operation.contract, status);
  const response = await dispatchWrite(parts, ticket, context, observation, () => dispatch(request, signal, { ...responseOverlay(operation.contract), download, final, headerTracked: headerTracking(ticket) }), signal);
  return { dispatch, prepared, precondition, response };
}

export function heldPage(page: ReturnType<typeof createPager>["page"], observation: TransportObservation): typeof page {
  return async (current, number) => {
    const parsed = await page(current, number);
    if (current.body instanceof ReadableStream && observation.downloads.at(-1) === current.body) observation.downloads.pop();
    return parsed;
  };
}

export async function sendComposed(parts: ExecutorParts, ticket: ComposedTicket, context: InvocationContext, observation: TransportObservation, wait: unknown, signal?: AbortSignal): Promise<Readonly<Record<string, unknown>>> {
  const operation = ticket.operation;
  const values = ticket.request.bound_values;
  const { dispatch, prepared, precondition, response } = await sendRequest(parts, ticket, context, observation, signal);
  const status = response.status;
  const inventory = pagedInventory(operation, status, ticket.policy, parts.input.lifecycle);
  const pager = createPager(parts, ticket, signal, inventory);
  const pageSearch = pagedSearch(operation, status, ticket.policy.match, parts.input.limits.projection, signal);
  const result = await operationLifecycle(parts.input, parts.resolver, operation, prepared, response, values, withVerifiedPoll(dispatch, observation), { defer: !observation.earlier_write_verified && wait === false, once: observation.earlier_write_verified === true, follow: wait === true, page: heldPage(pager.page, observation), ...(pageSearch ? { search: pageSearch } : {}), ...(signal ? { signal } : {}) });
  const plan: SendPlan = { ...ticket, ...(precondition ? { precondition } : {}), ...(pageSearch ? { pageSearch } : {}) };
  return report(parts, plan, status, result, context, observation, false, signal, pager.files, inventory?.received);
}

export async function followVerifiedWrite(parts: ExecutorParts, ticket: ComposedTicket, context: InvocationContext, observation: TransportObservation, recovered: NonNullable<Awaited<ReturnType<typeof recoverWrite>>>, signal?: AbortSignal) {
  const operation = ticket.operation;
  const read = createOperationTransport(parts.input, context, executionLane(operation), observation, false, parts.dispatcher);
  observation.verified_poll = { url: recovered.url, response: recovered.observed };
  const result = await operationLifecycle(parts.input, parts.resolver, operation, ticket.request, recovered.accepted, ticket.request.bound_values, withVerifiedPoll(read, observation), { once: true, ...(signal ? { signal } : {}) });
  return { ...await report(parts, ticket, recovered.accepted.status, result, context, observation, false, signal), earlier_write_verified: true };
}

export async function continueLifecycle(parts: ExecutorParts, plan: SendPlan, request: LifecycleRequest, status: number, continuation: Continuation, context: InvocationContext, observation: TransportObservation, signal?: AbortSignal): Promise<Readonly<Record<string, unknown>>> {
  const dispatch = createOperationTransport(parts.input, context, executionLane(plan.operation), observation, false, parts.dispatcher);
  const response = { status, headers: {}, body: null };
  const result = await operationLifecycle(parts.input, parts.resolver, plan.operation, request, response, {}, dispatch, { ...continuation, ...(signal ? { signal } : {}) });
  return report(parts, plan, status, result, context, observation, plan.operation.entry.effect === catalogConfig.effects.write, signal);
}
