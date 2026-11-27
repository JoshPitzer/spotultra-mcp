import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomBytes, randomUUID, type BinaryToTextEncoding } from "node:crypto";
import { readFileSync } from "node:fs";
import { lstat, open, readFile, rename, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { contractsConfig, GatewayError } from "@spotultra/gateway-core";
import { configurationConfig } from "../configuration/config.js";
import { dataConfig } from "./config.js";
import { cleanDirectory, directoryIdentity, openDirectory, spoolDirectory } from "./spool-directory.js";

const abortEvent = contractsConfig.platform.events.abort;
const files = configurationConfig.files;
const settings = dataConfig.spool;
const textEncoding = files.text_encoding as BufferEncoding;

export interface SpoolWriter {
  readonly path: string;
  write(bytes: Uint8Array): Promise<void>;
  end(): Promise<void>;
  discard(): Promise<void>;
}

export interface SpooledFacts {
  readonly characters: number;
  readonly bytes: number;
  readonly sha256: string;
}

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

function decoded(bytes: Uint8Array): string {
  return new TextDecoder(files.decoder_label, { ignoreBOM: true }).decode(bytes);
}

function digestOf(bytes: Uint8Array): string {
  return createHash(files.digest.algorithm).update(bytes).digest(files.digest.encoding as BinaryToTextEncoding);
}

function missing(): never {
  throw new GatewayError(settings.missing.code, settings.missing.message);
}

function verified(bytes: Uint8Array, facts: SpooledFacts): string {
  if (bytes.byteLength !== facts.bytes || digestOf(bytes) !== facts.sha256) missing();
  return decoded(bytes);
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

function codePoints(bytes: Uint8Array): number {
  let count = 0;
  for (const byte of bytes) if ((byte & files.utf8_continuation.mask) !== files.utf8_continuation.value) count += 1;
  return count;
}

export function createSpool(folder: string, checkMaxBytes: number): Spool {
  let opening: Promise<boolean> | undefined;
  let opened = false;
  const held = join(folder, settings.held_directory);
  let openingHeld: Promise<boolean> | undefined;
  const owned = new Map<string, string>();
  async function release(location: string): Promise<void> {
    const identity = owned.get(location);
    if (identity === undefined || dirname(location) !== held) return;
    if (await spoolDirectory(folder) && await spoolDirectory(held, identity)) {
      await rm(location, { force: true });
      owned.delete(location);
    }
  }
  const pending = new Map<string, SpooledFacts>();
  const live = new Map<string, ScopeState>();
  const calls = new AsyncLocalStorage<ScopeState | undefined>();
  const factsOf = (value: string): SpooledFacts | undefined => calls.getStore()?.entries.get(value);
  async function settle(scope: SpoolScope, delivered?: boolean): Promise<void> {
    const state = live.get(scope.id);
    if (state === undefined || state !== scope) return;
    state.stopWaiting?.();
    state.released = true;
    live.delete(state.id);
    if (!delivered || state.stopWaiting === undefined) await Promise.allSettled([...state.claimed].map(release));
    if (await spoolDirectory(folder)) await Promise.allSettled([...state.entries.keys()].map((path) => rm(path, { force: true })));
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
      let bytes: Uint8Array;
      try { bytes = readFileSync(value); } catch { return missing(); }
      return verified(bytes, facts);
    },
    digest: (text) => digestOf(Buffer.from(text, textEncoding)),
    owns: (location) => owned.has(location),
    async claim(value) {
      const state = calls.getStore();
      if (!state || state.released || !state.entries.has(value) || dirname(value) !== folder || !await spoolDirectory(folder)) return undefined;
      openingHeld ??= openDirectory(held);
      let ready: boolean;
      try { ready = await openingHeld; } finally { openingHeld = undefined; }
      if (!ready) return undefined;
      const identity = await directoryIdentity(held);
      if (!await spoolDirectory(folder) || !await spoolDirectory(held, identity)) return undefined;
      if (!await lstat(value).then((info) => info.isFile(), () => false)) return undefined;
      const location = join(held, randomUUID());
      await rename(value, location);
      owned.set(location, identity);
      if (state.released) { await release(location); return undefined; }
      state.claimed.add(location);
      return location;
    },
    release,
    async prepared(signal) {
      const state = calls.getStore();
      if (state === undefined) return;
      const abort = (): void => { void settle(state).catch(() => undefined); };
      state.stopWaiting = () => signal.removeEventListener(abortEvent, abort);
      signal.addEventListener(abortEvent, abort, { once: true });
      if (signal.aborted) { await settle(state); return; }
      if (await spoolDirectory(folder)) await Promise.allSettled([...state.entries.keys()].map((path) => rm(path, { force: true })));
    },
    writing(scope) { live.get(scope.id)?.stopWaiting?.(); },
    settle,
    async open() {
      if (basename(folder) !== String(process.pid)) return undefined;
      if (!opened) {
        opening ??= openDirectory(folder).catch(() => false);
        opened = await opening;
        opening = undefined;
      }
      if (!opened || !await spoolDirectory(folder)) return undefined;
      const path = join(folder, randomUUID());
      const handle = await open(path, files.write_flag, files.private_file_mode);
      let closed = false;
      let characters = 0;
      let bytes = 0;
      const digest = createHash(files.digest.algorithm);
      const finish = async (): Promise<void> => {
        if (closed) return;
        closed = true;
        await handle.close();
      };
      return {
        path,
        async write(piece) {
          characters += codePoints(piece);
          bytes += piece.byteLength;
          digest.update(piece);
          await handle.appendFile(piece);
        },
        async end() {
          await finish();
          pending.set(path, { characters, bytes, sha256: digest.digest(files.digest.encoding as BinaryToTextEncoding) });
        },
        async discard() {
          await finish().catch(() => undefined);
          if (await spoolDirectory(folder)) await rm(path, { force: true });
        },
      };
    },
    async take(path) {
      const facts = pending.get(path);
      pending.delete(path);
      if (facts === undefined || dirname(path) !== folder || !await spoolDirectory(folder)) return missing();
      const bytes = await readFile(path);
      await rm(path, { force: true });
      return verified(bytes, facts);
    },
    async remove(paths) {
      for (const path of paths) pending.delete(path);
      if (await spoolDirectory(folder)) await Promise.allSettled(paths.filter((path) => dirname(path) === folder).map((path) => rm(path, { force: true })));
    },
    async close() {
      pending.clear();
      for (const state of live.values()) { state.stopWaiting?.(); state.released = true; }
      live.clear();
      owned.clear();
      if (opened) await cleanDirectory(folder);
    },
  };
}
