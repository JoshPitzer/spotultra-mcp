import { stat } from "node:fs/promises";
import { join } from "node:path";
import type { JsonObject } from "@spotultra/gateway-core";
import { fill } from "../configuration/text.js";
import type { DataState } from "../configuration/data.js";
import type { ApplicationConfiguration } from "../configuration/types.js";
import { quoteArgument } from "../instructions/launcher.js";
import { programFor } from "../instructions/pages.js";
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

export function dataLocationWarning(configuration: ApplicationConfiguration): JsonObject {
  return { warning: { code: dataConfig.errors.codes.location_invalid, message: fill(configuration.settings.data_messages.record_invalid, { record: configuration.data_location_path, program: programFor(configuration) }) } };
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

function placeholders(configuration: ApplicationConfiguration, location: DataLocationState): Readonly<Record<string, string>> {
  return {
    program: programFor(configuration),
    record: location.recorded_in,
    ...(location.data_root === undefined ? {} : { path: location.data_root, path_argument: quoteArgument(location.data_root) }),
    ...(location.downloads === undefined ? {} : { downloads: location.downloads }),
    ...(location.files === undefined ? {} : { files: location.files }),
    ...(location.source === undefined ? {} : { source: location.source }),
  };
}

export function downloadsNotice(configuration: ApplicationConfiguration, location: DataLocationState): string {
  return fill(configuration.settings.downloads_notice[location.state], placeholders(configuration, location));
}

export function dataStatus(configuration: ApplicationConfiguration, location: DataLocationState): JsonObject {
  const messages = configuration.settings.data_messages;
  const template = location.state === states.record_invalid ? messages.record_invalid : messages.status[location.state as Exclude<DataState, "record_invalid">];
  return {
    state: location.state,
    ...(location.data_root === undefined ? {} : { data_root: location.data_root }),
    ...(location.downloads === undefined ? {} : { downloads: location.downloads }),
    ...(location.files === undefined ? {} : { files: location.files }),
    ...(location.source === undefined ? {} : { source: location.source }),
    recorded_in: location.recorded_in,
    next_step: fill(template, placeholders(configuration, location)),
  };
}
