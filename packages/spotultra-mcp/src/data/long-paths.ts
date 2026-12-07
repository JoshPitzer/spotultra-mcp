import type { JsonObject } from "@spotultra/gateway-core";
import { fill } from "../configuration/text.js";
import { quoteArgument } from "../instructions/launcher.js";
import { dataConfig } from "./config.js";
import { localSystem, type SyncSystem } from "./sync-folders.js";
import type { SyncNoticeInput } from "./sync-notice.js";

const settings = dataConfig.long_paths;
const enabledSetting = new RegExp(settings.enabled_pattern.source, settings.enabled_pattern.flags);

export type LongPathState = keyof typeof settings.states;

export type LongPathInput = SyncNoticeInput;

export interface LongPathFinding {
  readonly data_root: string;
  readonly characters: number;
  readonly threshold: number;
  readonly state: Exclude<LongPathState, "enabled">;
}

export function dataRootThreshold(): number {
  return settings.windows_path_characters - settings.separator_characters - settings.deepest_relative_characters - settings.margin_characters;
}

export async function windowsLongPaths(system: SyncSystem = localSystem): Promise<LongPathState | undefined> {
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

export function longPathWarning(finding: LongPathFinding, input: LongPathInput): JsonObject {
  const values = {
    deepest: String(settings.deepest_relative_characters),
    data_root: finding.data_root,
    characters: String(finding.characters),
    state: settings.messages[finding.state],
    program: input.program,
    suggested_argument: quoteArgument(settings.suggested_data_home, settings.platform as NodeJS.Platform),
    move_flag: input.flags.move_data,
  };
  return {
    code: settings.code,
    data_root: finding.data_root,
    data_root_characters: finding.characters,
    threshold_characters: finding.threshold,
    windows_long_paths: finding.state,
    message: fill(settings.messages.warning, values),
  };
}
