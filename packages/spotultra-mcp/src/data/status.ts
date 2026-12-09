import { stat } from "node:fs/promises";
import { join } from "node:path";
import type { DataState } from "../configuration/data.js";
import type { ApplicationConfiguration } from "../configuration/types.js";
import { dataConfig } from "./config.js";

const states = dataConfig.status.states;

export interface DataLocationState {
  readonly state: DataState;
  readonly recorded_in: string;
  readonly data_root?: string;
  readonly downloads?: string;
  readonly files?: string;
  readonly source?: string;
}

export function dataSourceLabel(configuration: ApplicationConfiguration): string | undefined {
  if (configuration.data_source === "option") return configuration.settings.cli.options.data_home;
  if (configuration.data_source === "environment") return configuration.settings.environment.data_home;
  if (configuration.data_source === "record") return configuration.settings.data_messages.recorded_source;
  return undefined;
}

export async function dataLocationState(configuration: ApplicationConfiguration): Promise<DataLocationState> {
  const recorded_in = configuration.data_location_path;
  const root = configuration.data_home;
  const source = dataSourceLabel(configuration);
  if (root === undefined || source === undefined) return { state: (configuration.data_location_invalid ? states.record_invalid : states.not_set_up) as DataState, recorded_in };
  const present = await stat(root).then((status) => status.isDirectory(), () => false);
  if (!present) return { state: (configuration.data_source === "record" ? states.missing : states.not_created) as DataState, data_root: root, source, recorded_in };
  return { state: states.ready as DataState, data_root: root, downloads: join(root, configuration.settings.data.downloads_directory), files: join(root, configuration.settings.data.files_directory), source, recorded_in };
}
