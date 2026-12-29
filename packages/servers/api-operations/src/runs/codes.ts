import { runsConfig } from "./config.js";
import { executionConfig, sourcesConfig, type ListScope, type PagingMode } from "@spotultra/server-core";

const { vocabularies } = sourcesConfig.shape;

export const pagingModes = Object.freeze(Object.fromEntries(vocabularies.paging.map((mode) => [mode, mode]))) as { readonly [K in PagingMode]: K };
export const listScopes = Object.freeze(Object.fromEntries(vocabularies.scope.map((scope) => [scope, scope]))) as { readonly [K in ListScope]: K };

const { statuses } = runsConfig.codes;
export const ended: readonly string[] = [statuses.completed, statuses.failed, statuses.stopped];

const invoked = executionConfig.invoke.statuses;
export const passable: readonly string[] = [invoked.failed, invoked.refused];
export const failing: readonly string[] = [invoked.failed, invoked.refused];
export const ending: readonly string[] = [invoked.accepted];
