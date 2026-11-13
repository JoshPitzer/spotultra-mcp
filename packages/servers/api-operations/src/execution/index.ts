import type { OperationEngine, OperationEngineInput } from "../ports/index.js";
import { compose } from "./engine/compose.js";
import { form } from "./engine/form.js";
import type { EngineParts } from "./engine/parts.js";
import { send } from "./engine/send.js";
import { createOperationResolver } from "./resolve.js";
import { clearTicket, type ComposedTicket, type ResumeTicket } from "./state.js";
import { createTicketStore } from "./tickets.js";

export function createOperationEngine(input: OperationEngineInput): OperationEngine {
  const settings = { ttl_ms: input.limits.ticket_ttl_ms, max_entries: input.limits.max_tickets, ...(input.now ? { now: input.now } : {}) };
  const parts: EngineParts = {
    input,
    resolver: createOperationResolver(input),
    digests: createTicketStore<ComposedTicket>({ ...settings, dispose: clearTicket }),
    resumes: createTicketStore<ResumeTicket>(settings),
  };
  return {
    form: (request) => form(parts, request),
    compose: (request, context, signal) => compose(parts, request, context, signal),
    send: (request, context, signal) => send(parts, request, context, signal),
    async close() {
      parts.digests.close();
      parts.resumes.close();
    },
  };
}
