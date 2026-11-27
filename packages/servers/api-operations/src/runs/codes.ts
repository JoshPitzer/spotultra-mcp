import { runsConfig } from "./config.js";
import { interleave, sourcesConfig, type ListScope, type PagingMode } from "@spotultra/server-core";

const { vocabularies } = sourcesConfig.shape;

export const pagingModes = Object.freeze(Object.fromEntries(vocabularies.paging.map((mode) => [mode, mode]))) as { readonly [K in PagingMode]: K };
export const listScopes = Object.freeze(Object.fromEntries(vocabularies.scope.map((scope) => [scope, scope]))) as { readonly [K in ListScope]: K };

const { codes: { statuses }, limits, texts } = runsConfig;
export const ended: readonly string[] = [statuses.completed, statuses.failed, statuses.stopped];
export const limitNote = interleave(texts.not_sent_limit, [String(limits.skip_failures.max_consecutive)]);
