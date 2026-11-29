import type { OperationExecutor, OperationExecutorInput, OperationFormResolver } from "../ports/index.js";
import { executionConfig } from "./config.js";
import { compose } from "./executor/compose.js";
import { form } from "./executor/form.js";
import type { ExecutorParts } from "./executor/parts.js";
import { send } from "./executor/send.js";
import { read } from "./executor/stored.js";
import { createOperationResolver } from "./resolve.js";
import { createTicketDisposal, type PreparedTicket, type ResumeTicket, type SavedResultStore } from "./state.js";
import { createTicketStore } from "./tickets.js";
import { createOperationInvoker } from "./invoke.js";
import type { UncertainWrites } from "./uncertain.js";

export function createOperationExecutor(input: OperationExecutorInput, requestMember: (key: string) => string, results: SavedResultStore, uncertain: UncertainWrites): OperationExecutor & OperationFormResolver {
  const settings = { ttl_ms: input.limits.ticket_ttl_ms, max_entries: input.limits.max_tickets, ...(input.now ? { now: input.now } : {}) };
  const disposal = createTicketDisposal(input.spool);
  const parts: ExecutorParts = {
    input, requestMember,
    release: disposal.release,
    resolver: createOperationResolver(input),
    digests: createTicketStore<PreparedTicket>({ ...settings, dispose: disposal.release }),
    resumes: createTicketStore<ResumeTicket>({
      ...settings,
      ttl_ms: settings.ttl_ms ?? executionConfig.tickets.resume_ttl_ms,
      max_entries: settings.max_entries ?? executionConfig.tickets.max_resume_tickets,
    }),
    results,
    uncertain,
  };
  return {
    invoker: createOperationInvoker(parts),
    form: async (request) => (await form(parts, request)).reply,
    resolvedForm: (request) => form(parts, request),
    compose: (request, context, signal) => compose(parts, request, context, signal),
    send: (request, context, signal) => send(parts, request, context, signal),
    read: (request, context, signal) => read(parts, request, context, signal),
    async close() {
      parts.digests.close();
      parts.resumes.close();
      parts.results.close();
      parts.uncertain.close();
      await disposal.drain();
    },
  };
}

export const executorSettings = executionConfig.settings;
export { documentedScopes, holdsAny } from "./scopes.js";
