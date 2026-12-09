import { dirname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { GatewayError, isObject, type JsonObject } from "@spotultra/gateway-core";
import { missing, readJson } from "./json.js";
import { configurationConfig } from "./config.js";

const { errors, files } = configurationConfig;

function refusal(error: { readonly code: string; readonly message: string }): GatewayError {
  return new GatewayError(error.code, error.message);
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
