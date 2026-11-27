import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomBytes, randomUUID, type BinaryToTextEncoding } from "node:crypto";
import { readFileSync } from "node:fs";
import { lstat, mkdir, open, readFile, readdir, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { GatewayError } from "@spotultra/gateway-core";
import { configurationConfig } from "../configuration/config.js";
import type { RuntimeSettings } from "../configuration/types.js";
import { dataConfig } from "./config.js";
import { alive } from "./endpoints.js";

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
  delivered: boolean;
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
  claimed(value: string, location: string): boolean;
  deliver(): void;
  settle(scope: SpoolScope): Promise<void>;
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

export async function sweepSpool(folder: string, runtime: RuntimeSettings["direct_host"]): Promise<void> {
  const parent = dirname(folder);
  let names: string[];
  try { names = await readdir(parent); }
  catch { return; }
  for (const name of names) {
    const pid = Number(name);
    if (Number.isSafeInteger(pid) && String(pid) === name && pid !== process.pid && !alive(pid, runtime)) await rm(join(parent, name), { recursive: true, force: true });
  }
}

function codePoints(bytes: Uint8Array): number {
  let count = 0;
  for (const byte of bytes) if ((byte & files.utf8_continuation.mask) !== files.utf8_continuation.value) count += 1;
  return count;
}

async function privateFolder(folder: string): Promise<boolean> {
  const ready = await stat(dirname(dirname(folder))).then((facts) => facts.isDirectory(), () => false);
  if (!ready) return false;
  await mkdir(folder, { recursive: true, mode: files.private_directory_mode });
  const [parent, own] = await Promise.all([lstat(dirname(folder)), lstat(folder)]);
  return parent.isDirectory() && own.isDirectory() && (process.getuid === undefined || own.uid === process.getuid()) && (own.mode & files.permission_bits) === files.private_directory_mode;
}

export function createSpool(folder: string, checkMaxBytes: number): Spool {
  const pending = new Map<string, SpooledFacts>();
  const live = new Map<string, ScopeState>();
  const calls = new AsyncLocalStorage<ScopeState | undefined>();
  const factsOf = (value: string): SpooledFacts | undefined => calls.getStore()?.entries.get(value);
  async function settle(scope: SpoolScope): Promise<void> {
    const state = live.get(scope.id);
    if (state === undefined || state !== scope) return;
    state.released = true;
    live.delete(state.id);
    const paths = [...state.entries.keys(), ...state.delivered ? [] : state.claimed];
    await Promise.allSettled(paths.map((path) => rm(path, { force: true })));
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
      const state: ScopeState = { id: randomBytes(settings.call_id_bytes).toString(settings.call_id_encoding as BufferEncoding), request, entries, claimed: new Set(), delivered: false, released: false };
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
    claimed(value, location) {
      const state = calls.getStore();
      if (state === undefined || state.released || !state.entries.has(value)) return false;
      state.claimed.add(location);
      return true;
    },
    deliver() {
      const state = calls.getStore();
      if (state !== undefined) state.delivered = true;
    },
    settle,
    async open() {
      if (!await privateFolder(folder).catch(() => false)) return undefined;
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
          await rm(path, { force: true });
        },
      };
    },
    async take(path) {
      const facts = pending.get(path);
      pending.delete(path);
      const bytes = await readFile(path);
      await rm(path, { force: true });
      return facts === undefined ? decoded(bytes) : verified(bytes, facts);
    },
    async remove(paths) {
      for (const path of paths) pending.delete(path);
      await Promise.allSettled(paths.map((path) => rm(path, { force: true })));
    },
    async close() {
      pending.clear();
      for (const state of live.values()) state.released = true;
      live.clear();
      await rm(folder, { recursive: true, force: true });
    },
  };
}
