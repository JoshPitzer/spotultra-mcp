import { stat } from "node:fs/promises";
import { join } from "node:path";
import type { JsonObject } from "@spotultra/gateway-core";
import { fill } from "../configuration/text.js";
import type { ApplicationConfiguration, DataState } from "../configuration/types.js";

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
  return { warning: { code: "data_location_invalid", message: fill(configuration.settings.data_messages.record_invalid, { record: configuration.data_location_path }) } };
}

export async function dataLocationState(configuration: ApplicationConfiguration): Promise<DataLocationState> {
  const recorded_in = configuration.data_location_path;
  const root = configuration.data_home;
  const source = dataSourceLabel(configuration);
  if (root === undefined || source === undefined) return { state: configuration.data_location_invalid ? "record_invalid" : "not_set_up", recorded_in };
  const present = await stat(root).then((status) => status.isDirectory(), () => false);
  if (!present) return { state: configuration.data_source === "record" ? "missing" : "not_created", data_root: root, source, recorded_in };
  return { state: "ready", data_root: root, downloads: join(root, configuration.settings.data.downloads_directory), files: join(root, configuration.settings.data.files_directory), source, recorded_in };
}

function placeholders(location: DataLocationState): Readonly<Record<string, string>> {
  return {
    record: location.recorded_in,
    ...(location.data_root === undefined ? {} : { path: location.data_root }),
    ...(location.downloads === undefined ? {} : { downloads: location.downloads }),
    ...(location.files === undefined ? {} : { files: location.files }),
    ...(location.source === undefined ? {} : { source: location.source }),
  };
}

export function downloadsNotice(configuration: ApplicationConfiguration, location: DataLocationState): string {
  return fill(configuration.settings.downloads_notice[location.state], placeholders(location));
}

export function dataStatus(configuration: ApplicationConfiguration, location: DataLocationState): JsonObject {
  const messages = configuration.settings.data_messages;
  const template = location.state === "record_invalid" ? messages.record_invalid : messages.status[location.state];
  return {
    state: location.state,
    ...(location.data_root === undefined ? {} : { data_root: location.data_root }),
    ...(location.downloads === undefined ? {} : { downloads: location.downloads }),
    ...(location.files === undefined ? {} : { files: location.files }),
    ...(location.source === undefined ? {} : { source: location.source }),
    recorded_in: location.recorded_in,
    next_step: fill(template, placeholders(location)),
  };
}
