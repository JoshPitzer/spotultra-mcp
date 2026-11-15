import { shared } from "../shared/config.js";
import { ApiOperationsError } from "../shared/errors.js";
import { pattern } from "../shared/pattern.js";
import type { JsonObject } from "../shared/json.js";
import { catalogConfig } from "./config.js";
import type { CatalogEntry, CatalogFilters } from "./types.js";

const { errors, limits, search } = catalogConfig;
const tokenSeparator = pattern(search.token_separator);

function normalized(value: string): string {
  return value.normalize(shared.text.normalization).toLowerCase().replace(tokenSeparator, search.token_joiner).trim();
}

export function filterCatalog(entries: readonly CatalogEntry[], filters: CatalogFilters = {}): readonly CatalogEntry[] {
  return entries.filter((entry) => (filters.provider === undefined || entry.provider === filters.provider)
    && (filters.domain === undefined || entry.domain === filters.domain)
    && (filters.area === undefined || entry.area === filters.area)
    && (filters.effect === undefined || entry.effect === filters.effect)
    && (filters.method === undefined || entry.method === filters.method.toUpperCase())
    && (filters.path === undefined || entry.path === filters.path));
}

export function catalogSummary(entry: CatalogEntry): JsonObject {
  return {
    id: entry.id, provider: entry.provider, plane: entry.plane, domain: entry.domain, area: entry.area, action: entry.action,
    capability: entry.capability, operation: entry.operation, description: entry.summary,
    method: entry.method, path: entry.path, host: entry.host, effect: entry.effect, execution_identity: entry.execution_identity,
    contract_sha256: entry.contract_sha256, fixed_query: { ...entry.fixed_query },
    ...(entry.selector === undefined ? {} : { selector: entry.selector }),
    ...(entry.retired === undefined ? {} : { retired: entry.retired as unknown as JsonObject }),
  };
}

function searchable(entry: CatalogEntry): string {
  return normalized([entry.id, entry.plane, entry.capability, entry.operation, entry.method, entry.path, entry.host, entry.effect,
    entry.execution_identity, entry.summary, ...entry.search_terms].join(search.token_joiner));
}

function pageValid(offset: number, limit: number): boolean {
  return Number.isSafeInteger(offset) && offset >= 0 && Number.isSafeInteger(limit) && limit >= 1 && limit <= limits.max_page_size;
}

export function createCatalogSearch(entries: readonly CatalogEntry[]): (query?: string, offset?: number, limit?: number, filters?: CatalogFilters) => Promise<JsonObject> {
  const text = new Map(entries.map((entry) => [entry.id, searchable(entry)]));
  return async (query = "", offset = 0, limit = limits.default_page_size, filters = {}) => {
    if (typeof query !== "string" || !pageValid(offset, limit)) throw new ApiOperationsError(shared.codes.input_invalid, errors.page_invalid.message);
    const tokens = normalized(query).split(search.token_joiner).filter(Boolean);
    const found = filterCatalog(entries, filters).filter((entry) => tokens.every((token) => text.get(entry.id)?.includes(token)));
    const matched = [...found.filter((entry) => entry.retired === undefined), ...found.filter((entry) => entry.retired !== undefined)];
    const items = matched.slice(offset, offset + limit).map(catalogSummary);
    const next = offset + items.length;
    return { query, filters: { ...filters }, total: matched.length, offset, limit, items, next_offset: next < matched.length ? next : null };
  };
}
