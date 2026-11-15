import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { Ajv, type Plugin, type ValidateFunction } from "ajv";
import formatsModule, { type FormatsPluginOptions } from "ajv-formats";
import { GatewayError, isObject, type JsonObject } from "@spotultra/gateway-core";

export function missing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

export async function readJson(path: string, maxBytes?: number): Promise<unknown> {
  try {
    if (maxBytes !== undefined && (await stat(path)).size > maxBytes) {
      throw new GatewayError("configuration_too_large", "The configuration file exceeds its configured byte limit.");
    }
    const bytes = await readFile(path);
    if (maxBytes !== undefined && bytes.byteLength > maxBytes) {
      throw new GatewayError("configuration_too_large", "The configuration file exceeds its configured byte limit.");
    }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown;
  } catch (error) {
    if (error instanceof GatewayError) throw error;
    if (missing(error)) throw error;
    throw new GatewayError("configuration_invalid", "A configuration file could not be read as valid UTF-8 JSON.");
  }
}

export async function readText(path: string): Promise<string> {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(await readFile(path));
  } catch {
    throw new GatewayError("package_invalid", "A shipped resource could not be read.");
  }
}

export async function applicationPackage(entry: string): Promise<{ root: string; manifest: JsonObject }> {
  let directory = dirname(fileURLToPath(entry));
  while (true) {
    try {
      const manifest = await readJson(resolve(directory, "package.json"));
      if (!isObject(manifest)) throw new GatewayError("package_invalid", "The application package metadata is invalid.");
      return { root: directory, manifest: manifest as JsonObject };
    } catch (error) {
      if (!missing(error)) throw error;
      const parent = dirname(directory);
      if (parent === directory) throw new GatewayError("package_missing", "Application package metadata was not found.");
      directory = parent;
    }
  }
}

export function resourcePath(root: string, value: unknown): string {
  if (typeof value !== "string" || isAbsolute(value)) throw new GatewayError("package_invalid", "A resource path is invalid.");
  const path = resolve(root, value);
  const nested = relative(root, path);
  if (nested.startsWith("..") || isAbsolute(nested)) throw new GatewayError("package_invalid", "A resource is outside its package.");
  return path;
}

export function validator(schema: unknown): ValidateFunction {
  if (!isObject(schema)) throw new GatewayError("schema_invalid", "A maintained configuration schema is invalid.");
  const ajv = new Ajv({ strict: false, allErrors: false, validateFormats: true });
  const addFormats = formatsModule as unknown as Plugin<FormatsPluginOptions>;
  addFormats(ajv);
  return ajv.compile(schema);
}

export function validated<T>(validate: ValidateFunction, value: unknown): T {
  if (!validate(value)) throw new GatewayError("configuration_invalid", "Configuration does not match its declared schema.");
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
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${randomUUID()}.pending`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { flag: "wx", mode: 0o600 });
  await rename(temporary, path);
}
