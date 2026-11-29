import { shared } from "../shared/config.js";
import { pattern } from "../shared/pattern.js";
import type { InvocationContext } from "../ports/index.js";
import { executionConfig } from "./config.js";
import { digestHex, randomHex } from "../shared/digest.js";

const codes = executionConfig.codes;
export const tokenPattern = pattern(shared.patterns.sha256_hex);

export interface TicketStore<T> {
  issue(value: T, context: InvocationContext): string;
  consume(token: string, context: InvocationContext): T | undefined;
  read(token: string, context: InvocationContext): T | undefined;
  close(): void;
}

export function ownerKey(context: InvocationContext): string {
  if (!context || typeof context.tenant_id !== "string" || !context.tenant_id || typeof context.account_id !== "string" || !context.account_id) throw new Error(codes.invocation_context_invalid);
  return digestHex(JSON.stringify([context.tenant_id.toLowerCase(), context.account_id]));
}

export function issueToken(): string {
  return randomHex(executionConfig.tickets.token_bytes);
}

export function createTicketStore<T>(input: { readonly ttl_ms: number | undefined; readonly max_entries: number | undefined; readonly now?: () => number; readonly dispose?: (value: T) => void }): TicketStore<T> {
  const ttl = input.ttl_ms;
  const capacity = input.max_entries;
  if (ttl !== undefined && (!Number.isSafeInteger(ttl) || ttl < 1) || capacity !== undefined && (!Number.isSafeInteger(capacity) || capacity < 1)) throw new Error(codes.ticket_settings_invalid);
  const clock = input.now ?? Date.now;
  const entries = new Map<string, { readonly value: T; readonly owner: string; readonly expiry?: { readonly at: number; readonly timer: NodeJS.Timeout } }>();
  let closed = false;
  function remove(token: string): void {
    const entry = entries.get(token);
    if (entry?.expiry) clearTimeout(entry.expiry.timer);
    entries.delete(token);
    if (entry) input.dispose?.(entry.value);
  }
  function prune(now: number): void {
    for (const [token, entry] of entries) if (entry.expiry && entry.expiry.at <= now) remove(token);
  }
  function owned(token: string, context: InvocationContext): T | undefined {
    if (closed || !tokenPattern.test(token)) return undefined;
    if (ttl !== undefined) {
      const now = clock();
      if (!Number.isSafeInteger(now) || now < 0) return undefined;
      prune(now);
    }
    const entry = entries.get(token);
    return entry && entry.owner === ownerKey(context) ? entry.value : undefined;
  }
  return Object.freeze({
    issue(value: T, context: InvocationContext): string {
      if (closed) throw new Error(codes.ticket_store_closed);
      const owner = ownerKey(context);
      let expiry;
      if (ttl !== undefined) {
        const now = clock();
        if (!Number.isSafeInteger(now) || now < 0 || !Number.isSafeInteger(now + ttl)) throw new Error(codes.ticket_clock_invalid);
        prune(now);
        expiry = { at: now + ttl, timer: setTimeout(() => { if (!closed) prune(clock()); }, ttl).unref() };
      }
      while (capacity !== undefined && entries.size >= capacity) {
        const oldest = entries.keys().next().value;
        if (oldest === undefined) break;
        remove(oldest);
      }
      const token = issueToken();
      entries.set(token, { value, owner, ...(expiry ? { expiry } : {}) });
      return token;
    },
    consume(token: string, context: InvocationContext): T | undefined {
      const value = owned(token, context);
      if (value !== undefined) {
        const expiry = entries.get(token)!.expiry;
        if (expiry) clearTimeout(expiry.timer);
        entries.delete(token);
      }
      return value;
    },
    read: owned,
    close(): void {
      closed = true;
      for (const token of entries.keys()) remove(token);
    },
  });
}
