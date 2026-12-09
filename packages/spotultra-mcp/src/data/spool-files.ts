import { createHash, randomUUID, type BinaryToTextEncoding } from "node:crypto";
import { readFileSync } from "node:fs";
import { lstat, open, readFile, rename, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { GatewayError } from "@spotultra/gateway-core";
import { configurationConfig } from "../configuration/config.js";
import { dataConfig } from "./config.js";
import { cleanDirectory, directoryIdentity, openDirectory, spoolDirectory } from "./spool-directory.js";
import type { SpooledFacts, SpoolWriter } from "./spool-types.js";

const files = configurationConfig.files;
const settings = dataConfig.spool;
const textEncoding = files.text_encoding as BufferEncoding;

function decoded(bytes: Uint8Array): string {
  return new TextDecoder(files.decoder_label, { ignoreBOM: true }).decode(bytes);
}

function digestOf(bytes: Uint8Array): string {
  return createHash(files.digest.algorithm).update(bytes).digest(files.digest.encoding as BinaryToTextEncoding);
}

export function missing(): never {
  throw new GatewayError(settings.missing.code, settings.missing.message);
}

export function verified(bytes: Uint8Array, facts: SpooledFacts): string {
  if (bytes.byteLength !== facts.bytes || digestOf(bytes) !== facts.sha256) missing();
  return decoded(bytes);
}

function codePoints(bytes: Uint8Array): number {
  let count = 0;
  for (const byte of bytes) if ((byte & files.utf8_continuation.mask) !== files.utf8_continuation.value) count += 1;
  return count;
}

export function createSpoolFiles(folder: string, completed: (path: string, facts: SpooledFacts) => void) {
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
  return {
    async open(): Promise<SpoolWriter | undefined> {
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
          completed(path, { characters, bytes, sha256: digest.digest(files.digest.encoding as BinaryToTextEncoding) });
        },
        async discard() {
          await finish().catch(() => undefined);
          if (await spoolDirectory(folder)) await rm(path, { force: true });
        },
      };
    },
    async claim(value: string, claimed: (location: string) => boolean): Promise<string | undefined> {
      if (dirname(value) !== folder || !await spoolDirectory(folder)) return undefined;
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
      if (!claimed(location)) { await release(location); return undefined; }
      return location;
    },
    release,
    owns: (location: string) => owned.has(location),
    read(value: string, facts: SpooledFacts): string {
      let bytes: Uint8Array;
      try { bytes = readFileSync(value); } catch { return missing(); }
      return verified(bytes, facts);
    },
    digest: (text: string) => digestOf(Buffer.from(text, textEncoding)),
    async take(path: string, facts: SpooledFacts | undefined): Promise<string> {
      if (facts === undefined || dirname(path) !== folder || !await spoolDirectory(folder)) return missing();
      const bytes = await readFile(path);
      await rm(path, { force: true });
      return verified(bytes, facts);
    },
    async clearEntries(paths: readonly string[]): Promise<void> {
      if (await spoolDirectory(folder)) await Promise.allSettled(paths.map((path) => rm(path, { force: true })));
    },
    async remove(paths: readonly string[]): Promise<void> {
      if (await spoolDirectory(folder)) await Promise.allSettled(paths.filter((path) => dirname(path) === folder).map((path) => rm(path, { force: true })));
    },
    async close(): Promise<void> {
      owned.clear();
      if (opened) await cleanDirectory(folder);
    },
  };
}
