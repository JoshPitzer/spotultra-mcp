import { runsConfig } from "./config.js";
import { sourcesConfig, type ListScope, type PagingMode } from "@spotultra/server-core";

const { vocabularies } = sourcesConfig.shape;

export const pagingModes = Object.freeze(Object.fromEntries(vocabularies.paging.map((mode) => [mode, mode]))) as { readonly [K in PagingMode]: K };
export const listScopes = Object.freeze(Object.fromEntries(vocabularies.scope.map((scope) => [scope, scope]))) as { readonly [K in ListScope]: K };

const { statuses } = runsConfig.codes;
export const ended: readonly string[] = [statuses.completed, statuses.failed, statuses.stopped];

export function runLifetime(status: string, finishedTtlMs = runsConfig.limits.finished_run_ttl_ms): number {
  return ended.includes(status) ? finishedTtlMs : Number.POSITIVE_INFINITY;
}
