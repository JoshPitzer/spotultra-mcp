import { stat } from "node:fs/promises";
import { join } from "node:path";
import type { JsonObject } from "@spotultra/gateway-core";
import { fill } from "../configuration/text.js";
import type { ApplicationConfiguration } from "../configuration/types.js";

export function dataSourceLabel(configuration: ApplicationConfiguration): string | undefined {
  if (configuration.data_source === "option") return configuration.settings.cli.options.data_home;
  if (configuration.data_source === "environment") return configuration.settings.environment.data_home;
  if (configuration.data_source === "record") return configuration.data_location_path;
  return undefined;
}

export function dataLocationWarning(configuration: ApplicationConfiguration): JsonObject {
  return { warning: { code: "data_location_invalid", message: fill(configuration.settings.data_messages.record_invalid, { record: configuration.data_location_path }) } };
}

export async function dataStatus(configuration: ApplicationConfiguration): Promise<JsonObject> {
  const messages = configuration.settings.data_messages;
  const recorded_in = configuration.data_location_path;
  const root = configuration.data_home;
  const source = dataSourceLabel(configuration);
  if (root === undefined || source === undefined) {
    if (configuration.data_location_invalid) return { state: "record_invalid", recorded_in, next_step: fill(messages.record_invalid, { record: recorded_in }) };
    return { state: "not_set_up", recorded_in, next_step: messages.status.not_set_up };
  }
  const present = await stat(root).then((status) => status.isDirectory(), () => false);
  if (!present) return { state: "missing", data_root: root, source, recorded_in, next_step: fill(messages.status.missing, { path: root }) };
  const downloads = join(root, configuration.settings.data.downloads_directory);
  return { state: "ready", data_root: root, downloads, source, recorded_in, next_step: fill(messages.status.ready, { downloads }) };
}
