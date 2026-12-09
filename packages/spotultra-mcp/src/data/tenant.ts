import { stat } from "node:fs/promises";
import { join } from "node:path";
import { isObject, type JsonObject } from "@spotultra/gateway-core";
import { privateJsonEncoding, readJson, writePrivateJson } from "../configuration/files.js";
import { saveTenant } from "../configuration/profile.js";
import { fill } from "../configuration/text.js";
import type { ApplicationConfiguration } from "../configuration/types.js";
import { dataConfig } from "./config.js";
import { dataLocationState } from "./status.js";

const { states, reply: keys, messages } = dataConfig.tenant;

async function recorded(path: string, key: string): Promise<unknown> {
  try {
    const value = await readJson(path);
    return isObject(value) ? value[key] : undefined;
  }
  catch { return undefined; }
}

export async function recordTenant(configuration: ApplicationConfiguration, dataRoot: string | undefined, tenantId: string | undefined): Promise<string | undefined> {
  if (dataRoot === undefined || tenantId === undefined) return undefined;
  if (!await stat(dataRoot).then((status) => status.isDirectory(), () => false)) return undefined;
  const { tenant_file: file, tenant_key: key } = configuration.settings.data;
  const path = join(dataRoot, file);
  if (await recorded(path, key) !== tenantId) await writePrivateJson(path, { [key]: tenantId });
  return path;
}

function overriddenBy(configuration: ApplicationConfiguration, tenantId: string): string | undefined {
  const variable = configuration.settings.environment.tenant_id;
  const value = process.env[variable];
  return value === undefined || value === "" || value === tenantId ? undefined : variable;
}

export async function setTenant(configuration: ApplicationConfiguration, tenantId: string): Promise<JsonObject> {
  privateJsonEncoding();
  const change = await saveTenant(configuration, tenantId);
  const record = await recordTenant(configuration, (await dataLocationState(configuration)).data_root, tenantId);
  const variable = overriddenBy(configuration, tenantId);
  const warnings = [
    ...(variable === undefined ? [] : [fill(messages.overridden, { variable })]),
    ...(record === undefined ? [fill(messages.not_recorded, { directory: configuration.settings.data.directory })] : []),
  ];
  return {
    [keys.state]: states.saved,
    [keys.tenant_id]: tenantId,
    ...(change.previous_tenant_id === undefined ? {} : { [keys.previous_tenant_id]: change.previous_tenant_id }),
    ...(change.removed_client_id === undefined ? {} : { [keys.removed_client_id]: change.removed_client_id }),
    [keys.profile]: configuration.profile_path,
    ...(record === undefined ? {} : { [keys.recorded_for_cli]: record }),
    ...(warnings.length === 0 ? {} : { [keys.warnings]: warnings }),
    [keys.next]: change.removed_client_id === undefined ? messages.next : fill(messages.next_app_removed, { client_id: change.removed_client_id }),
  };
}
