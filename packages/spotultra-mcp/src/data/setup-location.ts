import { GatewayError } from "@spotultra/gateway-core";
import { dataRootFor, type DataMessages } from "../configuration/data.js";
import { fill } from "../configuration/text.js";
import type { ApplicationConfiguration } from "../configuration/types.js";
import { dataConfig } from "./config.js";
import type { RelocationChoice } from "./relocation.js";
import { dataSourceLabel } from "./status.js";
import { localFolderSuggestion } from "./sync-folders.js";
import { localSystem } from "./system.js";

export interface SetupLocation {
  readonly root: string;
  readonly source: string;
  readonly chosen_with: string;
}

function locationRequired(messages: DataMessages, reason: keyof DataMessages["location_reasons"], configuration: ApplicationConfiguration, program: string): GatewayError {
  return new GatewayError(dataConfig.errors.codes.home_required, fill(messages.location_required, {
    program,
    reason: fill(messages.location_reasons[reason], { record: configuration.data_location_path }),
  }));
}

export async function setupLocation(configuration: ApplicationConfiguration, relocation: RelocationChoice, program: string): Promise<SetupLocation> {
  const settings = configuration.settings;
  const messages = settings.data_messages;
  const option = settings.cli.options.data_home;
  const source = dataSourceLabel(configuration);
  if (configuration.data_home !== undefined && source !== undefined) {
    if (configuration.data_source !== "record") return { root: configuration.data_home, source, chosen_with: source };
    if (relocation !== "none") throw locationRequired(messages, "no_target", configuration, program);
    return { root: configuration.data_home, source, chosen_with: option };
  }
  if (configuration.data_location_invalid) throw locationRequired(messages, "record_invalid", configuration, program);
  const parent = await localFolderSuggestion(localSystem);
  if (parent === undefined) throw locationRequired(messages, "home_synced", configuration, program);
  return { root: dataRootFor(parent, settings.data), source: messages.default_source, chosen_with: option };
}
