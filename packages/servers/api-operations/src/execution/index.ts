import type { OperationExecutor, OperationExecutorInput } from "../ports/index.js";
import { executionConfig } from "./config.js";
import { compose } from "./executor/compose.js";
import { form } from "./executor/form.js";
import type { ExecutorParts } from "./executor/parts.js";
import { send } from "./executor/send.js";
import { createOperationResolver } from "./resolve.js";
import { clearTicket, type ComposedTicket, type ResumeTicket } from "./state.js";
import { createTicketStore } from "./tickets.js";

export function createOperationExecutor(input: OperationExecutorInput): OperationExecutor {
  const settings = { ttl_ms: input.limits.ticket_ttl_ms, max_entries: input.limits.max_tickets, ...(input.now ? { now: input.now } : {}) };
  const parts: ExecutorParts = {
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

export const executorSettings = executionConfig.settings;
