import type { Agent } from "undici";
import { contractsConfig } from "../contracts/config.js";
import { lifecycleKinds } from "../lifecycle/support.js";
import { readPath } from "../lifecycle/index.js";
import { linkedValues } from "../lifecycle/bindings.js";
import type { InvocationContext, OperationExecutorInput } from "../ports/index.js";
import { shared } from "../shared/config.js";
import { pattern } from "../shared/pattern.js";
import { executionConfig } from "./config.js";
import { executionLane } from "./identity.js";
import { linkedServices } from "./lifecycle.js";
import type { OperationResolver } from "./resolve.js";
import type { ComposedTicket } from "./state.js";
import { createOperationTransport, type TransportObservation, type TransportResponse } from "./transport.js";

export interface RecoveryDependencies {
  readonly dispatcher: () => Agent;
  readonly input: OperationExecutorInput;
  readonly resolver: OperationResolver;
}

const settings = executionConfig.invoke.refresh_evidence;

const uuid = pattern(shared.patterns.uuid);
const acceptedStatus = contractsConfig.bounds.accepted_status;

function refreshRead(ticket: ComposedTicket) {
  const lifecycle = ticket.operation.contract.responseVariants.find((variant) => variant.status === acceptedStatus)?.lifecycle;
  if (lifecycle?.kind !== lifecycleKinds.accepted_with_reconciliation_read || lifecycle.reads !== undefined) return undefined;
  const read = lifecycle.read;
  return read.target && read.bindings.some((binding) => binding.from === settings.binding && binding.to === settings.slot) ? read : undefined;
}

export function refreshCorrelation(ticket: ComposedTicket, id?: string): string | undefined {
  return id && uuid.test(id) && refreshRead(ticket) ? id : undefined;
}

export async function recoverRefresh(parts: RecoveryDependencies, ticket: ComposedTicket, context: InvocationContext, observation: TransportObservation, correlation: string, signal?: AbortSignal) {
  const read = refreshRead(ticket);
  if (!read?.target || !uuid.test(correlation)) return undefined;
  const lastStatus = observation.last_status;
  try {
    const services = linkedServices(parts.input, parts.resolver);
    const linked = await services.resolve(read.plane, read.spotultraId);
    if (linked.contract.method !== shared.http.methods.get || !linked.reference || ticket.linked[linked.reference] !== linked.digest) return undefined;
    const headers = { [settings.header]: correlation };
    const values = linkedValues(ticket.request.bound_values, read.bindings, { status: acceptedStatus, headers, body: null });
    const request = services.compose(linked, values);
    const dispatch = createOperationTransport(parts.input, context, executionLane(ticket.operation), observation, false, parts.dispatcher);
    const reply = await dispatch(request, signal, { evidenceCheck: true });
    const status = readPath(reply.body, read.completion.path).value;
    if (!linked.contract.responseVariants.some((variant) => variant.status === reply.status) || typeof status !== "string") return undefined;
    if (reply.status !== acceptedStatus && ![...read.completion.succeededValues, ...read.completion.failedValues, ...read.completion.pendingValues].includes(status)) return undefined;
    const accepted: TransportResponse = { status: acceptedStatus, headers: { ...headers, [read.target.header.toLowerCase()]: request.url }, body: null, media_type: shared.http.media_types.json };
    return { accepted, observed: reply, url: request.url };
  } catch { return undefined; }
  finally {
    if (lastStatus === undefined) delete observation.last_status;
    else observation.last_status = lastStatus;
  }
}
