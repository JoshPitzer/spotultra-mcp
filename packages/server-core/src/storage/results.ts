import { DatabaseSync } from "node:sqlite";
import statements from "../../config/storage/results.json" with { type: "json" };
import { executionConfig } from "../execution/config.js";
import type { SavedResultStore } from "../execution/state.js";
import { createTicketStore, issueToken, ownerKey, tokenPattern } from "../execution/tickets.js";
import type { OperationExecutorLimits } from "../ports/index.js";

function openIndex() {
  const database = new DatabaseSync("");
  try {
    database.exec(statements.create);
    return { database, insert: database.prepare(statements.insert), lookup: database.prepare(statements.lookup) };
  } catch (error) {
    database.close();
    throw error;
  }
}

export function createSavedResultStore<T>(limits: Pick<OperationExecutorLimits, "max_results" | "result_ttl_ms">, now?: () => number): SavedResultStore<T> {
  if (limits.max_results !== undefined || limits.result_ttl_ms !== undefined) {
    return createTicketStore<T>({ max_entries: limits.max_results, ttl_ms: limits.result_ttl_ms, ...(now ? { now } : {}) });
  }
  let index: ReturnType<typeof openIndex> | undefined;
  let closed = false;
  return {
    issue(value, context) {
      if (closed) throw new Error(executionConfig.codes.ticket_store_closed);
      const token = issueToken();
      const owner = ownerKey(context);
      index ??= openIndex();
      index.insert.run(token, owner, JSON.stringify(value));
      return token;
    },
    read(token, context) {
      if (!index || !tokenPattern.test(token)) return undefined;
      const row = index.lookup.get(token, ownerKey(context));
      return row === undefined ? undefined : JSON.parse(row.metadata as string) as T;
    },
    close() {
      closed = true;
      index?.database.close();
      index = undefined;
    },
  };
}
