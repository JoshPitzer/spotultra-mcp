import type { JsonObject } from "@spotultra/gateway-core";
import type { LongPathFinding } from "../data/long-paths.js";
import type { SyncFinding } from "../data/sync-notice.js";
import { localSystem } from "../data/system.js";
import { longPathWarning } from "./long-paths.js";
import { syncFolderWarning, type SyncNoticeInput } from "./sync-notice.js";

export function dataWarnings(syncFolder: SyncFinding | undefined, longPaths: LongPathFinding | undefined, notice: SyncNoticeInput): JsonObject[] {
  return [...syncFolder === undefined ? [] : [syncFolderWarning(syncFolder, notice, localSystem.platform)], ...longPaths === undefined ? [] : [longPathWarning(longPaths, notice)]];
}
