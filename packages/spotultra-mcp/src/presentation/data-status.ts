import type { JsonObject } from "@spotultra/gateway-core";
import type { DataReport } from "../shared/status-report.js";
import { fill } from "../configuration/text.js";
import type { DataState } from "../configuration/data.js";
import type { ApplicationConfiguration } from "../configuration/types.js";
import { quoteArgument } from "../shared/launcher.js";
import { programFor } from "../instructions/pages.js";
import { dataConfig } from "../data/config.js";
import type { DataLocationState } from "../data/status.js";

const states = dataConfig.status.states;

export function dataLocationWarning(configuration: ApplicationConfiguration): JsonObject {
  return { warning: { code: dataConfig.errors.codes.location_invalid, message: fill(configuration.settings.data_messages.record_invalid, { record: configuration.data_location_path, program: programFor(configuration) }) } };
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

export function dataStatus(configuration: ApplicationConfiguration, location: DataLocationState): DataReport {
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
