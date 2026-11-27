import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { Ajv, type Plugin, type ValidateFunction } from "ajv";
import formatsModule, { type FormatsPluginOptions } from "ajv-formats";
import { GatewayError, isObject, type JsonObject } from "@spotultra/gateway-core";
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

export async function applicationPackage(entry: string): Promise<{ root: string; manifest: JsonObject }> {
  let directory = dirname(fileURLToPath(entry));
  while (true) {
    try {
      const manifest = await readJson(resolve(directory, files.manifest_file));
      if (!isObject(manifest)) throw refusal(errors.manifest_invalid);
      return { root: directory, manifest: manifest as JsonObject };
    } catch (error) {
      if (!missing(error)) throw error;
      const parent = dirname(directory);
      if (parent === directory) throw refusal(errors.manifest_missing);
      directory = parent;
    }
  }
}

export function resourcePath(root: string, value: unknown): string {
  if (typeof value !== "string" || isAbsolute(value)) throw refusal(errors.resource_path_invalid);
  const path = resolve(root, value);
  const nested = relative(root, path);
  if (nested.startsWith(files.parent_segment) || isAbsolute(nested)) throw refusal(errors.resource_outside);
  return path;
}

export function validator(schema: unknown): ValidateFunction {
  if (!isObject(schema)) throw refusal(errors.schema_invalid);
  const ajv = new Ajv({ strict: false, allErrors: false, validateFormats: true });
  const addFormats = formatsModule as unknown as Plugin<FormatsPluginOptions>;
  addFormats(ajv);
  return ajv.compile(schema);
}

export function validated<T>(validate: ValidateFunction, value: unknown): T {
  if (!validate(value)) throw refusal(errors.schema_mismatch);
  return value as T;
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
