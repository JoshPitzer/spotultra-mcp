import { readFileSync } from "node:fs";
import { lstat, mkdir, readFile, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { HeldText, LocalFile, OperationSpool, SpoolRegistry } from "../ports/index.js";
import { shared } from "../shared/config.js";
import { digestHex, randomHex } from "../shared/digest.js";
import { isObject } from "../shared/json.js";
import { storageConfig } from "./config.js";
import { refuse } from "./files.js";
import { createFileReader } from "./local.js";

const { spool: settings, errors } = storageConfig;
const textEncoding = shared.text.encoding as BufferEncoding;

export function createSpool(root: string | undefined, registry: SpoolRegistry | undefined): OperationSpool | undefined {
  if (root === undefined || registry === undefined) return undefined;
  const files = createFileReader(root);
  const held = join(root, settings.held_directory);
  const spooled = (value: unknown): value is string => typeof value === "string" && dirname(value) === root && registry.registered(value);
  function text(file: HeldText): string | undefined {
    if (file.bytes > registry!.check_max_bytes || dirname(file.location) !== held) return undefined;
    try {
      const bytes = readFileSync(file.location);
      return bytes.byteLength === file.bytes && digestHex(bytes) === file.sha256 ? new TextDecoder(shared.text.decoder_label, { ignoreBOM: true }).decode(bytes) : undefined;
    } catch { return undefined; }
  }
  async function claim(token: string): Promise<LocalFile> {
    const facts = await lstat(token).catch(() => refuse(errors.spooled_missing));
    if (!facts.isFile()) refuse(errors.spooled_missing);
    await mkdir(held, { recursive: true, mode: settings.folder_mode });
    const location = join(held, randomHex(settings.held_name_bytes));
    await rename(token, location).catch(() => refuse(errors.spooled_missing));
    if (!registry!.claimed(token, location)) {
      await rm(location, { force: true });
      refuse(errors.spooled_missing);
    }
    return files.find(location);
  }
  async function expand(value: unknown): Promise<unknown> {
    if (spooled(value)) return readFile(value, textEncoding).catch(() => refuse(errors.spooled_missing));
    if (Array.isArray(value)) {
      const entries: unknown[] = [];
      for (const entry of value) entries.push(await expand(entry));
      return entries;
    }
    if (!isObject(value)) return value;
    const output: Record<string, unknown> = {};
    for (const [name, entry] of Object.entries(value)) output[name] = await expand(entry);
    return output;
  }
  return Object.freeze({
    files, spooled, claim, expand, text,
    async release(location: string): Promise<void> { await rm(location, { force: true }).catch(() => undefined); },
  });
}
