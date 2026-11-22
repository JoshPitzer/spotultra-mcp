import { stat } from "node:fs/promises";
import { join } from "node:path";
import type { JsonObject } from "@spotultra/gateway-core";
import { fill } from "../configuration/text.js";
import type { ApplicationConfiguration } from "../configuration/types.js";
import type { DataLocationState } from "./status.js";

export async function cliInstallStatus(configuration: ApplicationConfiguration, location: DataLocationState, program: string): Promise<JsonObject> {
  const settings = configuration.settings.cli_install;
  const catalog = location.state === settings.catalog_state && location.data_root !== undefined ? join(location.data_root, configuration.settings.data.catalog_directory) : undefined;
  const installed = catalog !== undefined && await stat(join(catalog, settings.scaffold_file)).then((status) => status.isFile(), () => false);
  return { installed, message: installed ? fill(settings.messages.installed, { catalog: catalog! }) : fill(settings.messages.not_installed, { program }) };
}
