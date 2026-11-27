import { createHash, randomUUID, type BinaryToTextEncoding } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, open, readFile, readdir, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { configurationConfig } from "../configuration/config.js";
import type { RuntimeSettings } from "../configuration/types.js";
import { alive } from "./endpoints.js";

const files = configurationConfig.files;
const textEncoding = files.text_encoding as BufferEncoding;

export interface SpoolWriter {
  readonly path: string;
  write(bytes: Uint8Array): Promise<void>;
  end(): Promise<void>;
  discard(): Promise<void>;
}

export interface Spool {
  readonly folder: string;
  open(): Promise<SpoolWriter | undefined>;
  characters(value: string): number | undefined;
  read(value: string): string | undefined;
  equals(spooled: string, other: string): boolean;
  take(path: string): Promise<string>;
  remove(paths: readonly string[]): Promise<void>;
  close(): Promise<void>;
}

interface SpooledFacts {
  readonly characters: number;
  readonly bytes: number;
  readonly sha256: string;
}

function decoded(bytes: Uint8Array): string {
  return new TextDecoder(files.decoder_label, { ignoreBOM: true }).decode(bytes);
}

function digestOf(bytes: Uint8Array): string {
  return createHash(files.digest.algorithm).update(bytes).digest(files.digest.encoding as BinaryToTextEncoding);
}

async function contentOf(path: string): Promise<string> {
  return decoded(await readFile(path));
}

export async function expandSpooled(value: unknown, spool: Spool): Promise<unknown> {
  if (typeof value === "string" && spool.characters(value) !== undefined) return contentOf(value);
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

export async function sweepSpool(folder: string, settings: RuntimeSettings["direct_host"]): Promise<void> {
  const parent = dirname(folder);
  let names: string[];
  try { names = await readdir(parent); }
  catch { return; }
  for (const name of names) {
    const pid = Number(name);
    if (Number.isSafeInteger(pid) && String(pid) === name && pid !== process.pid && !alive(pid, settings)) await rm(join(parent, name), { recursive: true, force: true });
  }
}

function codePoints(bytes: Uint8Array): number {
  let count = 0;
  for (const byte of bytes) if ((byte & files.utf8_continuation.mask) !== files.utf8_continuation.value) count += 1;
  return count;
}

export function createSpool(folder: string, checkMaxBytes: number): Spool {
  const dataRoot = dirname(dirname(folder));
  const lengths = new Map<string, SpooledFacts>();
  function read(value: string): string | undefined {
    const facts = lengths.get(value);
    if (facts === undefined || facts.bytes > checkMaxBytes) return undefined;
    try {
      const bytes = readFileSync(value);
      return bytes.byteLength === facts.bytes && digestOf(bytes) === facts.sha256 ? decoded(bytes) : undefined;
    } catch { return undefined; }
  }
  return {
    folder,
    characters: (value) => lengths.get(value)?.characters,
    read,
    equals(spooled, other) {
      const left = lengths.get(spooled);
      if (left === undefined) return false;
      const right = lengths.get(other);
      if (right !== undefined) return left.sha256 === right.sha256;
      const bytes = Buffer.from(other, textEncoding);
      return bytes.byteLength === left.bytes && digestOf(bytes) === left.sha256;
    },
    async open() {
      const ready = await stat(dataRoot).then((facts) => facts.isDirectory(), () => false);
      if (!ready) return undefined;
      await mkdir(folder, { recursive: true, mode: files.private_directory_mode });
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
          lengths.set(path, { characters, bytes, sha256: digest.digest(files.digest.encoding as BinaryToTextEncoding) });
        },
        async discard() {
          await finish().catch(() => undefined);
          await rm(path, { force: true });
        },
      };
    },
    async take(path) {
      const text = await contentOf(path);
      lengths.delete(path);
      await rm(path, { force: true });
      return text;
    },
    async remove(paths) {
      for (const path of paths) lengths.delete(path);
      await Promise.allSettled(paths.map((path) => rm(path, { force: true })));
    },
    async close() {
      lengths.clear();
      await rm(folder, { recursive: true, force: true });
    },
  };
}
