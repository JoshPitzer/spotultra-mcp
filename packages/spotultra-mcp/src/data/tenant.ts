import { stat } from "node:fs/promises";
import { join } from "node:path";
import { isObject } from "@spotultra/gateway-core";
import { readJson, writePrivateJson } from "../configuration/files.js";
import type { ApplicationConfiguration } from "../configuration/types.js";

async function recorded(path: string, key: string): Promise<unknown> {
  try {
    const value = await readJson(path);
    return isObject(value) ? value[key] : undefined;
  }
  catch { return undefined; }
}

export async function recordTenant(configuration: ApplicationConfiguration, dataRoot: string | undefined, tenantId: string | undefined): Promise<void> {
  if (dataRoot === undefined || tenantId === undefined) return;
  if (!await stat(dataRoot).then((status) => status.isDirectory(), () => false)) return;
  const { tenant_file: file, tenant_key: key } = configuration.settings.data;
  const path = join(dataRoot, file);
  if (await recorded(path, key) === tenantId) return;
  await writePrivateJson(path, { [key]: tenantId });
}
