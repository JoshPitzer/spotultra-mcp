import type { CapabilityExecution } from "../../ports/index.js";
import type { InvocationContext } from "../../ports/index.js";
import { composeOperation, compositionDocument } from "../compose.js";
import { run } from "./outcome.js";
import { requestRecord, type ExecutorParts } from "./parts.js";
import { clearTicket } from "../state.js";
import { refuseUncertain, requestDigest } from "../uncertain.js";

export function compose(parts: ExecutorParts, request: unknown, context: InvocationContext, signal?: AbortSignal): Promise<CapabilityExecution> {
  return run(parts, request, async () => {
    const ticket = await composeOperation(parts.input, parts.resolver, requestRecord(request));
    if (ticket.operation.entry.effect === "write" && parts.uncertain.has(context, requestDigest(ticket.request.display))) {
      clearTicket(ticket);
      refuseUncertain();
    }
    const digest = parts.digests.issue(ticket, context);
    return compositionDocument(ticket, digest, parts.input.limits.ticket_ttl_ms);
  });
}
