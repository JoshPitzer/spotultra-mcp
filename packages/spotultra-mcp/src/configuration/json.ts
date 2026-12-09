import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";
import { GatewayError } from "@spotultra/gateway-core";
import { configurationConfig } from "./config.js";

const { errors, files } = configurationConfig;

function refusal(error: { readonly code: string; readonly message: string }): GatewayError {
  return new GatewayError(error.code, error.message);
}

export function missing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === files.missing_error;
}

export function privateJsonEncoding(): BufferEncoding {
  let encoding: string;
  try { encoding = new TextDecoder(files.decoder_label).encoding; }
  catch { throw refusal(errors.json_encoding_unsupported); }
  if (!Buffer.isEncoding(encoding)) throw refusal(errors.json_encoding_unsupported);
  return encoding;
}

export async function readJson(path: string, maxBytes?: number): Promise<unknown> {
  try {
    if (maxBytes !== undefined && (await stat(path)).size > maxBytes) {
      throw refusal(errors.too_large);
    }
    const bytes = await readFile(path);
    if (maxBytes !== undefined && bytes.byteLength > maxBytes) {
      throw refusal(errors.too_large);
    }
    return JSON.parse(new TextDecoder(files.decoder_label, { fatal: true }).decode(bytes)) as unknown;
  } catch (error) {
    if (error instanceof GatewayError) throw error;
    if (missing(error)) throw error;
    throw refusal(errors.json_unreadable);
  }
}

export async function readText(path: string): Promise<string> {
  try {
    return new TextDecoder(files.decoder_label, { fatal: true }).decode(await readFile(path));
  } catch {
    throw refusal(errors.resource_unreadable);
  }
}

export async function optionalProfile(path: string, maxBytes: number): Promise<unknown> {
  try {
    return await readJson(path, maxBytes);
  } catch (error) {
    if (missing(error)) return {};
    throw error;
  }
}

export async function writePrivateJson(path: string, value: unknown): Promise<void> {
  const encoding = privateJsonEncoding();
  await mkdir(dirname(path), { recursive: true, mode: files.private_directory_mode });
  const temporary = [path, randomUUID(), files.pending_suffix].join(files.name_separator);
  await writeFile(temporary, `${JSON.stringify(value, null, files.indent)}${files.line_end}`, { encoding, flag: files.write_flag, mode: files.private_file_mode });
  await rename(temporary, path);
}
