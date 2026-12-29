import { stat } from "node:fs/promises";
import { join } from "node:path";
import type { JsonObject } from "@spotultra/gateway-core";
import type { ApplicationConfiguration } from "../configuration/types.js";
import { dataConfig } from "./config.js";
import type { DataLocationState } from "./status.js";

export async function cliCatalogStatus(configuration: ApplicationConfiguration, location: DataLocationState): Promise<JsonObject> {
  const settings = configuration.settings.cli_install;
  const catalog = location.state === dataConfig.status.states.ready && location.data_root !== undefined ? join(location.data_root, configuration.settings.data.catalog_directory) : undefined;
  const ready = catalog !== undefined && await stat(join(catalog, settings.scaffold_file)).then((status) => status.isFile(), () => false);
  return { ready, path: catalog ?? null };
}
