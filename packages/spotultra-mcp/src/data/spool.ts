import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { contractsConfig } from "@spotultra/gateway-core";
import { dataConfig } from "./config.js";
import { createSpoolFiles, missing, verified } from "./spool-files.js";
import type { SpooledFacts, SpoolWriter } from "./spool-types.js";

export type { SpooledFacts, SpoolWriter } from "./spool-types.js";

const abortEvent = contractsConfig.platform.events.abort;
const settings = dataConfig.spool;

export interface SpoolScope {
  readonly id: string;
  readonly request: string | number;
  readonly entries: ReadonlyMap<string, SpooledFacts>;
}

interface ScopeState extends SpoolScope {
  readonly claimed: Set<string>;
  stopWaiting?: () => void;
  released: boolean;
}

export interface Spool {
  readonly folder: string;
  open(): Promise<SpoolWriter | undefined>;
  scope(request: string | number, paths: readonly string[]): SpoolScope;
  within<T>(scope: SpoolScope | undefined, run: () => T): T;
  current(): SpoolScope | undefined;
  find(id: string): SpoolScope | undefined;
  facts(value: string): SpooledFacts | undefined;
  read(value: string): string | undefined;
  digest(text: string): string;
  owns(location: string): boolean;
  claim(value: string): Promise<string | undefined>;
  release(location: string): Promise<void>;
  prepared(signal: AbortSignal): Promise<void>;
  writing(scope: SpoolScope): void;
  settle(scope: SpoolScope, delivered?: boolean): Promise<void>;
  take(path: string): Promise<string>;
  remove(paths: readonly string[]): Promise<void>;
  close(): Promise<void>;
}

export async function expandSpooled(value: unknown, spool: Spool): Promise<unknown> {
  if (typeof value === "string") {
    const facts = spool.facts(value);
    return facts === undefined ? value : verified(await readFile(value).catch(missing), facts);
  }
  if (Array.isArray(value)) {
    const entries: unknown[] = [];
    for (const entry of value) entries.push(await expandSpooled(entry, spool));
    return entries;
  }
  if (value === null || typeof value !== "object") return value;
  const output: Record<string, unknown> = {};
  for (const [name, entry] of Object.entries(value)) output[name] = await expandSpooled(entry, spool);
  return output;
}

export function createSpool(folder: string, checkMaxBytes: number): Spool {
  const pending = new Map<string, SpooledFacts>();
  const files = createSpoolFiles(folder, (path, facts) => { pending.set(path, facts); });
  const live = new Map<string, ScopeState>();
  const calls = new AsyncLocalStorage<ScopeState | undefined>();
  const factsOf = (value: string): SpooledFacts | undefined => calls.getStore()?.entries.get(value);
  async function settle(scope: SpoolScope, delivered?: boolean): Promise<void> {
    const state = live.get(scope.id);
    if (state === undefined || state !== scope) return;
    state.stopWaiting?.();
    state.released = true;
    live.delete(state.id);
    if (!delivered || state.stopWaiting === undefined) await Promise.allSettled([...state.claimed].map(files.release));
    await files.clearEntries([...state.entries.keys()]);
  }
  return {
    folder,
    scope(request, paths) {
      const entries = new Map<string, SpooledFacts>();
      for (const path of paths) {
        const facts = pending.get(path);
        if (facts === undefined) continue;
        pending.delete(path);
        entries.set(path, facts);
      }
      const state: ScopeState = { id: randomBytes(settings.call_id_bytes).toString(settings.call_id_encoding as BufferEncoding), request, entries, claimed: new Set(), released: false };
      live.set(state.id, state);
      return state;
    },
    within: (scope, run) => calls.run(scope as ScopeState | undefined, run),
    current: () => calls.getStore(),
    find: (id) => live.get(id),
    facts: factsOf,
    read(value) {
      const facts = factsOf(value);
      if (facts === undefined || facts.bytes > checkMaxBytes) return undefined;
      return files.read(value, facts);
    },
    digest: files.digest,
    owns: files.owns,
    async claim(value) {
      const state = calls.getStore();
      if (!state || state.released || !state.entries.has(value)) return undefined;
      return files.claim(value, (location) => {
        if (state.released) return false;
        state.claimed.add(location);
        return true;
      });
    },
    release: files.release,
    async prepared(signal) {
      const state = calls.getStore();
      if (state === undefined) return;
      const abort = (): void => { void settle(state).catch(() => undefined); };
      state.stopWaiting = () => signal.removeEventListener(abortEvent, abort);
      signal.addEventListener(abortEvent, abort, { once: true });
      if (signal.aborted) { await settle(state); return; }
      await files.clearEntries([...state.entries.keys()]);
    },
    writing(scope) { live.get(scope.id)?.stopWaiting?.(); },
    settle,
    open: files.open,
    async take(path) {
      const facts = pending.get(path);
      pending.delete(path);
      return files.take(path, facts);
    },
    async remove(paths) {
      for (const path of paths) pending.delete(path);
      await files.remove(paths);
    },
    async close() {
      pending.clear();
      for (const state of live.values()) { state.stopWaiting?.(); state.released = true; }
      live.clear();
      await files.close();
    },
  };
}
