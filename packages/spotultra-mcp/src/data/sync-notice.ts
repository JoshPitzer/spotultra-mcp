import { dataConfig } from "./config.js";
import { localFolderSuggestion, syncFolderFor, type SyncFolder } from "./sync-folders.js";
import { localSystem, type System } from "./system.js";

const settings = dataConfig.sync_folders;

type SyncPolicy = "refuse" | "warn";

export interface SyncInspectionInput {
  readonly data_root: string;
  readonly system?: System;
}

export interface SyncFinding extends SyncFolder {
  readonly data_root: string;
  readonly suggested_data_home?: string;
}

export async function findSyncFolder(input: SyncInspectionInput): Promise<SyncFinding | undefined> {
  const system = input.system ?? localSystem;
  const folder = await syncFolderFor(input.data_root, system);
  if (folder === undefined) return undefined;
  const suggested = await localFolderSuggestion(system);
  return { ...folder, data_root: input.data_root, ...(suggested === undefined ? {} : { suggested_data_home: suggested }) };
}

export function syncFolderAllowed(allowed: boolean): boolean {
  return allowed || settings.policy as SyncPolicy === "warn";
}
