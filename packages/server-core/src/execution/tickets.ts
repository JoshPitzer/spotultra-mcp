import { shared } from "../shared/config.js";
import { pattern } from "../shared/pattern.js";
import type { InvocationContext } from "../ports/index.js";
import { executionConfig } from "./config.js";
import { digestHex, randomHex } from "../shared/digest.js";

const codes = executionConfig.codes;
const tokenPattern = pattern(shared.patterns.sha256_hex);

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

export function createTicketStore<T>(input: { readonly ttl_ms: number; readonly max_entries: number; readonly now?: () => number; readonly dispose?: (value: T) => void }): TicketStore<T> {
  if (!Number.isSafeInteger(input.ttl_ms) || input.ttl_ms < 1 || !Number.isSafeInteger(input.max_entries) || input.max_entries < 1) throw new Error(codes.ticket_settings_invalid);
  const clock = input.now ?? Date.now;
  const entries = new Map<string, { readonly value: T; readonly owner: string; readonly expires: number; readonly timer: NodeJS.Timeout }>();
  let closed = false;
  function remove(token: string): void {
    const entry = entries.get(token);
    if (entry !== undefined) clearTimeout(entry.timer);
    entries.delete(token);
    if (entry) input.dispose?.(entry.value);
  }
  function prune(now: number): void {
    for (const [token, entry] of entries) if (entry.expires <= now) remove(token);
  }
  function owned(token: string, context: InvocationContext): T | undefined {
    if (closed || !tokenPattern.test(token)) return undefined;
    const now = clock();
    if (!Number.isSafeInteger(now) || now < 0) return undefined;
    prune(now);
    const entry = entries.get(token);
    return entry && entry.owner === ownerKey(context) ? entry.value : undefined;
  }
  return Object.freeze({
    issue(value: T, context: InvocationContext): string {
      if (closed) throw new Error(codes.ticket_store_closed);
      const now = clock();
      if (!Number.isSafeInteger(now) || now < 0 || !Number.isSafeInteger(now + input.ttl_ms)) throw new Error(codes.ticket_clock_invalid);
      prune(now);
      while (entries.size >= input.max_entries) {
        const oldest = entries.keys().next().value;
        if (oldest === undefined) break;
        remove(oldest);
      }
      const token = randomHex(executionConfig.tickets.token_bytes);
      const owner = ownerKey(context);
      const timer = setTimeout(() => { if (!closed) prune(clock()); }, input.ttl_ms).unref();
      entries.set(token, { value, owner, expires: now + input.ttl_ms, timer });
      return token;
    },
    consume(token: string, context: InvocationContext): T | undefined {
      const value = owned(token, context);
      if (value !== undefined) {
        clearTimeout(entries.get(token)!.timer);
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
