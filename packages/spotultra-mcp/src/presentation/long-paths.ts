import type { JsonObject } from "@spotultra/gateway-core";
import { fill } from "../configuration/text.js";
import { quoteArgument } from "../shared/launcher.js";
import { dataConfig } from "../data/config.js";
import type { LongPathFinding } from "../data/long-paths.js";
import type { SyncNoticeInput } from "./sync-notice.js";

const settings = dataConfig.long_paths;

export function longPathWarning(finding: LongPathFinding, input: SyncNoticeInput): JsonObject {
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
