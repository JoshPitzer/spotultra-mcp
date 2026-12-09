import { dataConfig } from "./config.js";
import { localSystem, type System } from "./system.js";

const settings = dataConfig.long_paths;
const enabledSetting = new RegExp(settings.enabled_pattern.source, settings.enabled_pattern.flags);

export type LongPathState = keyof typeof settings.states;

export interface LongPathInput {
  readonly data_root: string;
  readonly system?: System;
}

export interface LongPathFinding {
  readonly data_root: string;
  readonly characters: number;
  readonly threshold: number;
  readonly state: Exclude<LongPathState, "enabled">;
}

export function dataRootThreshold(): number {
  return settings.windows_path_characters - settings.separator_characters - settings.deepest_relative_characters - settings.margin_characters;
}

export async function windowsLongPaths(system: System = localSystem): Promise<LongPathState | undefined> {
  if (system.platform !== settings.platform) return undefined;
  const output = await system.run(settings.registry_command.command, settings.registry_command.arguments).catch(() => undefined);
  if (output === undefined) return settings.states.unknown as LongPathState;
  return (enabledSetting.test(output) ? settings.states.enabled : settings.states.disabled) as LongPathState;
}

export function longPathRisk(dataRoot: string, state: LongPathState | undefined): LongPathFinding | undefined {
  if (state === undefined || state === settings.states.enabled || dataRoot.length <= dataRootThreshold()) return undefined;
  return { data_root: dataRoot, characters: dataRoot.length, threshold: dataRootThreshold(), state: state as LongPathFinding["state"] };
}

export async function findLongPathRisk(input: LongPathInput): Promise<LongPathFinding | undefined> {
  const system = input.system ?? localSystem;
  if (system.platform !== settings.platform || input.data_root.length <= dataRootThreshold()) return undefined;
  return longPathRisk(input.data_root, await windowsLongPaths(system));
}
