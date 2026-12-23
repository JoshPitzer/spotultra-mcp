import type { OperationExecutor, OperationExecutorInput, OperationFormResolver } from "../ports/index.js";
import { acquireDispatcher } from "./dispatcher.js";
import { executionConfig } from "./config.js";
import { form } from "./executor/form.js";
import type { ExecutorParts } from "./executor/parts.js";
import { send } from "./executor/send.js";
import { read } from "./executor/stored.js";
import { createOperationResolver } from "./resolve.js";
import { createTicketDisposal, type ResumeTicket, type SavedResultStore, type StoredTicket } from "./state.js";
import { createTicketStore } from "./tickets.js";
import { createOperationInvoker } from "./invoke.js";
import type { UncertainWrites } from "./uncertain.js";

export function createOperationExecutor(input: OperationExecutorInput, requestMember: (key: string) => string, results: SavedResultStore<StoredTicket>, uncertain: UncertainWrites): OperationExecutor & OperationFormResolver {
  const settings = { ttl_ms: input.limits.ticket_ttl_ms, max_entries: input.limits.max_tickets, ...(input.now ? { now: input.now } : {}) };
  const disposal = createTicketDisposal(input.spool);
  const resumes = createTicketStore<ResumeTicket>({
    ...settings,
    ttl_ms: settings.ttl_ms ?? executionConfig.tickets.resume_ttl_ms,
    max_entries: settings.max_entries ?? executionConfig.tickets.max_resume_tickets,
  });
  const transport = acquireDispatcher();
  const parts: ExecutorParts = {
    dispatcher: transport.getDispatcher,
    input, requestMember,
    release: disposal.release,
    resolver: createOperationResolver(input),
    resumes,
    results,
    uncertain,
  };
  const invoker = createOperationInvoker(parts, transport.run);
  let closing: Promise<void> | undefined;
  return {
    invoker,
    form: async (request) => (await form(parts, request)).reply,
    resolvedForm: (request) => form(parts, request),
    send: (request, context, signal) => transport.run((dispatcher) => send({ ...parts, dispatcher }, request, context, signal)),
    read: (request, context, signal) => read(parts, request, context, signal),
    close() {
      closing ??= (async () => {
        try {
          parts.resumes.close();
          parts.results.close();
          parts.uncertain.close();
          await disposal.drain();
        } finally { await transport.close(); }
      })();
      return closing;
    },
  };
}

export { createOperationResolver } from "./resolve.js";
export const executorSettings = executionConfig.settings;
export { satisfiesScopes } from "./scopes.js";
