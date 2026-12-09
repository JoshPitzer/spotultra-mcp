import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { JsonObject } from "@spotultra/gateway-core";
import { writePrivateJson } from "../configuration/files.js";
import { dataConfig } from "./config.js";

const settings = dataConfig.diagnostics;

export class DiagnosticLocationUnavailable extends Error {}

export async function saveDiagnostic(downloads: string | undefined, diagnostic: JsonObject): Promise<string> {
  if (downloads === undefined) throw new DiagnosticLocationUnavailable();
  const path = join(downloads, settings.directory, `${randomUUID()}${settings.extension}`);
  await writePrivateJson(path, diagnostic);
  return path;
}
