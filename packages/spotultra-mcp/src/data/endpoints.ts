import { alive } from "./process.js";
import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { configurationConfig } from "../configuration/config.js";
import type { RuntimeSettings } from "../configuration/types.js";
import type { DataLayoutSettings } from "../configuration/data.js";
import { writeUserOnlyJson } from "./user-access.js";

type DirectSettings = RuntimeSettings["direct_host"];

export interface EndpointRecord {
  readonly endpoint: string;
  readonly key: string;
  readonly pid: number;
  readonly started_utc: string;
}

export function endpointFolder(dataRoot: string, data: DataLayoutSettings, server: string): string {
  return join(dataRoot, data.endpoints_directory, server);
}

const files = configurationConfig.files;
const pendingEnd = files.name_separator + files.pending_suffix;

function processOf(name: string, settings: DirectSettings): number | undefined {
  const at = name.indexOf(settings.file_extension);
  if (at <= 0) return undefined;
  const rest = name.slice(at + settings.file_extension.length);
  if (rest !== "" && !(rest.startsWith(files.name_separator) && rest.endsWith(pendingEnd))) return undefined;
  const stem = name.slice(0, at);
  const pid = Number(stem);
  return Number.isSafeInteger(pid) && pid > 0 && String(pid) === stem ? pid : undefined;
}

export async function sweepEndpoints(folder: string, settings: DirectSettings): Promise<void> {
  let names: string[];
  try { names = await readdir(folder); }
  catch { return; }
  for (const name of names) {
    const pid = processOf(name, settings);
    if (pid !== undefined && pid !== process.pid && !alive(pid)) await rm(join(folder, name), { recursive: true, force: true });
  }
}

export async function publishEndpoint(folder: string, record: EndpointRecord, settings: DirectSettings): Promise<string> {
  const path = join(folder, `${record.pid}${settings.file_extension}`);
  await writeUserOnlyJson(path, record);
  return path;
}

export async function withdrawEndpoint(path: string): Promise<void> {
  await rm(path, { force: true });
}
