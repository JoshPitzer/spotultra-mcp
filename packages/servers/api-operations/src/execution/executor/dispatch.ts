import type { LifecycleRequest, ReconciliationTracking } from "../../lifecycle/index.js";
import type { InvocationContext } from "../../ports/index.js";
import { contractStatus, operationLifecycle, preconditionRequest } from "../lifecycle.js";
import { isBinaryResponse } from "../projection.js";
import type { ResolvedOperation } from "../resolve.js";
import type { ComposedTicket } from "../state.js";
import { createOperationTransport, type TransportObservation } from "../transport.js";
import { responseOverlay } from "../wire.js";
import type { ExecutorParts, SendPlan } from "./parts.js";
import { finish } from "./result.js";

export interface Continuation {
  readonly operation_id?: string;
  readonly resume?: ReconciliationTracking;
}

function lane(operation: ResolvedOperation): "delegated" | "application" {
  return operation.contract.executionIdentity === "application_only" ? "application" : "delegated";
}

export async function sendComposed(parts: ExecutorParts, ticket: ComposedTicket, context: InvocationContext, observation: TransportObservation, defer: boolean, signal?: AbortSignal): Promise<Readonly<Record<string, unknown>>> {
  const operation = ticket.operation;
  const dispatch = createOperationTransport(parts.input, context, lane(operation), observation);
  const values = ticket.request.bound_values;
  const request = await preconditionRequest(parts.input, parts.resolver, operation, ticket.request, values, ticket.linked, dispatch, signal);
  const download = (status: number): boolean => isBinaryResponse(operation.contract, contractStatus(operation, status));
  const response = await dispatch(request, signal, { ...responseOverlay(operation.entry.wire_policy), download });
  const result = await operationLifecycle(parts.input, parts.resolver, operation, request, response, values, dispatch, { defer, ...(signal ? { signal } : {}) });
  return finish(parts, ticket, contractStatus(operation, response.status), result, context, signal);
}

export async function continueLifecycle(parts: ExecutorParts, plan: SendPlan, request: LifecycleRequest, status: number, continuation: Continuation, context: InvocationContext, observation: TransportObservation, signal?: AbortSignal): Promise<Readonly<Record<string, unknown>>> {
  const dispatch = createOperationTransport(parts.input, context, lane(plan.operation), observation);
  const response = { status, headers: {}, body: null };
  const result = await operationLifecycle(parts.input, parts.resolver, plan.operation, request, response, {}, dispatch, { ...continuation, ...(signal ? { signal } : {}) });
  return finish(parts, plan, status, result, context, signal);
}
