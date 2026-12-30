import { DatabaseSync } from "node:sqlite";
import { executionConfig } from "../execution/config.js";
import type { SavedResultStore } from "../execution/state.js";
import { issueToken, ownerKey, tokenPattern } from "../execution/tickets.js";
import { storageConfig } from "./config.js";

const statements = storageConfig.results;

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

export function createSavedResultStore<T>(): SavedResultStore<T> {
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
