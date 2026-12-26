import { localFolderSuggestion, syncFolderFor, type SyncFolder } from "./sync-folders.js";
import { localSystem } from "./system.js";

export interface SyncInspectionInput {
  readonly data_root: string;
}

export interface SyncFinding extends SyncFolder {
  readonly data_root: string;
  readonly suggested_data_home?: string;
}

export async function findSyncFolder(input: SyncInspectionInput): Promise<SyncFinding | undefined> {
  const system = localSystem;
  const folder = await syncFolderFor(input.data_root, system);
  if (folder === undefined) return undefined;
  const suggested = await localFolderSuggestion(system);
  return { ...folder, data_root: input.data_root, ...(suggested === undefined ? {} : { suggested_data_home: suggested }) };
}

export function syncFolderAllowed(allowed: boolean): boolean {
  return allowed;
}
