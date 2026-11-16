import type { CapabilityExecution } from "../../ports/index.js";
import type { InvocationContext } from "../../ports/index.js";
import { composeOperation, compositionDocument } from "../compose.js";
import { object } from "../errors.js";
import { run } from "./outcome.js";
import { referencedValues } from "./stored.js";
import { requestRecord, type ExecutorParts } from "./parts.js";
import { clearTicket } from "../state.js";
import { refuseUncertain, requestDigest } from "../uncertain.js";

export function compose(parts: ExecutorParts, request: unknown, context: InvocationContext, signal?: AbortSignal): Promise<CapabilityExecution> {
  return run(parts, request, async () => {
    const { from_result: references, ...input } = requestRecord(request);
    const given = object(input.values) ? input.values : {};
    const ticket = await composeOperation(parts.input, parts.resolver, references === undefined ? input : { ...input, values: { ...given, ...await referencedValues(parts, references, given, context) } });
    if (ticket.operation.entry.effect === "write" && parts.uncertain.has(context, requestDigest(ticket.request.display))) {
      clearTicket(ticket);
      refuseUncertain();
    }
    const digest = parts.digests.issue(ticket, context);
    return compositionDocument(ticket, digest, parts.input.limits.ticket_ttl_ms);
  });
}
