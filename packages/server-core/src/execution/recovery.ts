import type { Agent } from "undici";
import { readPath } from "../lifecycle/index.js";
import { followsItself, linkedValues } from "../lifecycle/bindings.js";
import type { InvocationContext, OperationExecutorInput } from "../ports/index.js";
import { shared } from "../shared/config.js";
import { pattern } from "../shared/pattern.js";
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

const uuid = pattern(shared.patterns.uuid);

export function writeCorrelation(ticket: ComposedTicket, id?: string): string | undefined {
  return ticket.operation.contract.recovery && id && uuid.test(id) ? id : undefined;
}

export async function recoverWrite(parts: RecoveryDependencies, ticket: ComposedTicket, context: InvocationContext, observation: TransportObservation, correlation: string, signal?: AbortSignal) {
  const recovery = ticket.operation.contract.recovery;
  if (!recovery?.read.target || !uuid.test(correlation)) return undefined;
  const { read, status: acceptedStatus, header } = recovery;
  const lastStatus = observation.last_status;
  try {
    const services = linkedServices(parts.input, parts.resolver);
    const linked = await services.resolve(read.plane, read.spotultraId);
    if (linked.contract.method !== shared.http.methods.get || !linked.reference || ticket.linked[linked.reference] !== linked.digest) return undefined;
    const headers = { [header]: correlation };
    const values = linkedValues(ticket.request.bound_values, read.bindings, { status: acceptedStatus, headers, body: null });
    const request = services.compose(linked, values);
    const dispatch = createOperationTransport(parts.input, context, executionLane(ticket.operation), observation, false, parts.dispatcher);
    const reply = await dispatch(request, signal, { evidenceCheck: true });
    const status = readPath(reply.body, read.completion.path).value;
    const variant = linked.contract.responseVariants.find(candidate => candidate.status === reply.status);
    if (!variant || typeof status !== "string" || !status.trim()) return undefined;
    if (!followsItself(linked.contract, variant.lifecycle) && ![...read.completion.succeededValues, ...read.completion.failedValues, ...read.completion.pendingValues].includes(status)) return undefined;
    const accepted: TransportResponse = { status: acceptedStatus, headers: { ...headers, [read.target.header.toLowerCase()]: request.url }, body: null, media_type: shared.http.media_types.json };
    return { accepted, observed: reply, url: request.url };
  } catch { return undefined; }
  finally {
    if (lastStatus === undefined) delete observation.last_status;
    else observation.last_status = lastStatus;
  }
}
