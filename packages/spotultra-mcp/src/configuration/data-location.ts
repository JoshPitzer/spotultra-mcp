import { isAbsolute } from "node:path";
import { isObject } from "@spotultra/gateway-core";
import { missing, readJson, writePrivateJson } from "./files.js";
import type { ApplicationConfiguration } from "./types.js";

export async function recordedDataHome(path: string, maxBytes: number): Promise<{ readonly root?: string; readonly invalid: boolean }> {
  let recorded: unknown;
  try { recorded = await readJson(path, maxBytes); }
  catch (error) { return { invalid: !missing(error) }; }
  const root = isObject(recorded) ? recorded.data_root : undefined;
  return typeof root === "string" && isAbsolute(root) ? { root, invalid: false } : { invalid: true };
}

export async function recordedDataRoot(configuration: ApplicationConfiguration): Promise<string | undefined> {
  return (await recordedDataHome(configuration.data_location_path, configuration.settings.profile_max_bytes)).root;
}

export async function saveDataLocation(configuration: ApplicationConfiguration, dataRoot: string): Promise<void> {
  await writePrivateJson(configuration.data_location_path, { data_root: dataRoot });
}
