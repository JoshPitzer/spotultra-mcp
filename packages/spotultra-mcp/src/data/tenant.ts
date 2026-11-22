import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { writePrivateJson } from "../configuration/files.js";
import type { ApplicationConfiguration } from "../configuration/types.js";

async function recorded(path: string, key: string, encoding: BufferEncoding): Promise<unknown> {
  try { return (JSON.parse(await readFile(path, encoding)) as Readonly<Record<string, unknown>>)[key]; }
  catch { return undefined; }
}

export async function recordTenant(configuration: ApplicationConfiguration, dataRoot: string | undefined, tenantId: string | undefined): Promise<void> {
  if (dataRoot === undefined || tenantId === undefined) return;
  if (!await stat(dataRoot).then((status) => status.isDirectory(), () => false)) return;
  const { tenant_file: file, tenant_key: key } = configuration.settings.data;
  const path = join(dataRoot, file);
  if (await recorded(path, key, configuration.settings.cli_install.encoding as BufferEncoding) === tenantId) return;
  await writePrivateJson(path, { [key]: tenantId });
}
