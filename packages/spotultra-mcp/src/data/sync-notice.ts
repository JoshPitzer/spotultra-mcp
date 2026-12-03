import { GatewayError, type JsonObject } from "@spotultra/gateway-core";
import { fill } from "../configuration/text.js";
import type { CliSettings } from "../configuration/types.js";
import { quoteArgument } from "../instructions/launcher.js";
import { dataConfig } from "./config.js";
import { localFolderSuggestion, localSystem, syncFolderFor, type SyncFolder, type SyncSystem } from "./sync-folders.js";

const settings = dataConfig.sync_folders;

type SyncPolicy = "refuse" | "warn";

export interface SyncNoticeInput {
  readonly data_root: string;
  readonly program: string;
  readonly flags: CliSettings["flags"];
  readonly system?: SyncSystem;
}

export interface SyncFinding extends SyncFolder {
  readonly data_root: string;
  readonly suggested_data_home?: string;
}

export async function findSyncFolder(input: SyncNoticeInput): Promise<SyncFinding | undefined> {
  const system = input.system ?? localSystem;
  const folder = await syncFolderFor(input.data_root, system);
  if (folder === undefined) return undefined;
  const suggested = await localFolderSuggestion(system);
  return { ...folder, data_root: input.data_root, ...(suggested === undefined ? {} : { suggested_data_home: suggested }) };
}

function values(finding: SyncFinding, input: SyncNoticeInput): Readonly<Record<string, string>> {
  return {
    program: input.program,
    provider: finding.provider,
    sync_root: finding.sync_root,
    data_root: finding.data_root,
    allow_flag: input.flags.allow_sync_folder,
    move_flag: input.flags.move_data,
    ...(finding.suggested_data_home === undefined ? {} : { suggested_argument: quoteArgument(finding.suggested_data_home, (input.system ?? localSystem).platform as NodeJS.Platform) }),
  };
}

function details(finding: SyncFinding): JsonObject {
  return {
    provider: finding.provider,
    sync_root: finding.sync_root,
    data_root: finding.data_root,
    ...(finding.suggested_data_home === undefined ? {} : { suggested_data_home: finding.suggested_data_home }),
  };
}

export function syncFolderAllowed(allowed: boolean): boolean {
  return allowed || settings.policy as SyncPolicy === "warn";
}

export function syncFolderWarning(finding: SyncFinding, input: SyncNoticeInput): JsonObject {
  const filled = values(finding, input);
  const suggestion = fill(finding.suggested_data_home === undefined ? settings.messages.move_without_suggestion : settings.messages.move_suggestion, filled);
  return { code: settings.code, ...details(finding), message: fill(settings.messages.warning, { ...filled, suggestion }) };
}

export function syncFolderRefusal(finding: SyncFinding, input: SyncNoticeInput): GatewayError {
  const filled = values(finding, input);
  const suggestion = fill(finding.suggested_data_home === undefined ? settings.messages.setup_without_suggestion : settings.messages.setup_suggestion, filled);
  return new GatewayError(settings.code, fill(settings.messages.refused, { ...filled, suggestion }), details(finding));
}
