import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { HeldText, LocalFile, OperationSpool, SpoolRegistry } from "../ports/index.js";
import { shared } from "../shared/config.js";
import { digestHex } from "../shared/digest.js";
import { isObject } from "../shared/json.js";
import { storageConfig } from "./config.js";
import { refuse } from "./files.js";
import { createFileReader } from "./local.js";

const { errors } = storageConfig;

export function createSpool(root: string | undefined, registry: SpoolRegistry | undefined): OperationSpool | undefined {
  if (root === undefined || registry === undefined) return undefined;
  const files = createFileReader(root);

  const sha256 = (value: string): string | undefined => dirname(value) === root ? registry.sha256(value) : undefined;
  const spooled = (value: unknown): value is string => typeof value === "string" && sha256(value) !== undefined;
  function text(file: HeldText): string | undefined {
    if (!registry!.owns(file.location) || file.bytes > registry!.check_max_bytes) return undefined;
    try {
      const bytes = readFileSync(file.location);
      return bytes.byteLength === file.bytes && digestHex(bytes) === file.sha256 ? new TextDecoder(shared.text.decoder_label, { ignoreBOM: true }).decode(bytes) : undefined;
    } catch { return undefined; }
  }
  async function claim(token: string): Promise<LocalFile> {
    const location = await registry!.claim(token).catch(() => undefined);
    if (location === undefined) return refuse(errors.spooled_missing);
    try { return await files.find(location); }
    catch (error) { await registry!.release(location).catch(() => undefined); throw error; }
  }
  async function expand(value: unknown): Promise<unknown> {
    if (spooled(value)) {
      const bytes = await readFile(value).catch(() => refuse(errors.spooled_missing));
      if (digestHex(bytes) !== sha256(value)) refuse(errors.spooled_missing);
      return new TextDecoder(shared.text.decoder_label, { ignoreBOM: true }).decode(bytes);
    }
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
    files, spooled, sha256, claim, expand, text,
    async boundedText(token: string, limit: number): Promise<string | undefined> {
      const expected = sha256(token);
      if (expected === undefined) return refuse(errors.spooled_missing);
      const file = await files.find(token);
      if (file.bytes > limit) return undefined;
      const bytes = Buffer.alloc(file.bytes);
      let offset = 0;
      for await (const chunk of files.chunks(token, undefined, undefined, file.revision)) {
        if (offset + chunk.length > bytes.length) return refuse(errors.spooled_missing);
        bytes.set(chunk, offset);
        offset += chunk.length;
      }
      if (offset !== file.bytes || digestHex(bytes) !== expected) return refuse(errors.spooled_missing);
      return new TextDecoder(shared.text.decoder_label, { ignoreBOM: true }).decode(bytes);
    },
    release: registry.release,
  });
}
