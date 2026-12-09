import type { JsonObject } from "@spotultra/gateway-core";
import type { ApplicationConfiguration } from "../configuration/types.js";

export interface ServerEntry {
  readonly name: string;
  readonly command: string;
  readonly args: readonly string[];
}

function chosenLocations(configuration: ApplicationConfiguration): readonly (readonly [string, string | undefined, boolean])[] {
  const options = configuration.settings.cli.options;
  return [
    [options.home, configuration.home, configuration.home_explicit],
    [options.profile, configuration.profile_path, configuration.profile_explicit],
    [options.data_home, configuration.data_home, configuration.data_source !== undefined && configuration.data_source !== "record"],
    [options.corpus_root, configuration.corpus_root, configuration.corpus_source !== undefined && configuration.corpus_source !== "installed"],
  ];
}

export function serverRegistration(configuration: ApplicationConfiguration): ServerEntry {
  const server = configuration.settings.onboarding.server;
  const locations = chosenLocations(configuration).filter((location): location is readonly [string, string, boolean] => location[2] && location[1] !== undefined);
  return {
    name: server.name,
    command: server.command,
    args: [configuration.entry_path, ...locations.flatMap(([option, value]) => [option, value])],
  };
}

export function serverEntry(configuration: ApplicationConfiguration): JsonObject {
  const entry = serverRegistration(configuration);
  return { ...entry, args: [...entry.args] };
}

