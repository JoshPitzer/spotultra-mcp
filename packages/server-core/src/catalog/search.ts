import { shared } from "../shared/config.js";
import { ApiOperationsError } from "../shared/errors.js";
import { pattern } from "../shared/pattern.js";
import type { JsonObject, JsonValue } from "../shared/json.js";
import { catalogConfig } from "./config.js";
import { parsedDimensions } from "./dimensions.js";
import type { CatalogLabels } from "./labels.js";
import { matchDimensions, type DimensionMatches } from "./matching.js";
import { folded } from "./words.js";
import type { CatalogEntry, CatalogFilters } from "./types.js";

const { errors, search } = catalogConfig;
const pathParameter = pattern(search.path_parameter);
const filterIgnored = pattern(search.filter_ignored);

function nameKey(value: string): string {
  return folded(value).replace(filterIgnored, "");
}

function pathShape(path: string): string {
  return folded(path).replace(pathParameter, search.path_parameter_blank);
}

export function filterCatalog(entries: readonly CatalogEntry[], filters: CatalogFilters): readonly CatalogEntry[] {
  return entries.filter((entry) => (filters.provider === undefined || nameKey(entry.provider) === nameKey(filters.provider))
    && (filters.domain === undefined || nameKey(entry.domain) === nameKey(filters.domain))
    && (filters.area === undefined || nameKey(entry.area) === nameKey(filters.area))
    && (filters.effect === undefined || folded(entry.effect) === folded(filters.effect))
    && (filters.method === undefined || folded(entry.method) === folded(filters.method))
    && (filters.path === undefined || pathShape(entry.path) === pathShape(filters.path)));
}

export function catalogSummary(entry: CatalogEntry): JsonObject {
  return {
    id: entry.id, provider: entry.provider, plane: entry.plane, domain: entry.domain, area: entry.area, action: entry.action,
    capability: entry.capability, operation: entry.operation, description: entry.summary,
    method: entry.method, path: entry.path, host: entry.host, effect: entry.effect, execution_identity: entry.execution_identity,
    fixed_query: { ...entry.fixed_query },
    ...(entry.selector === undefined ? {} : { selector: entry.selector }),
    ...(entry.note === undefined ? {} : { [catalogConfig.replies.note]: entry.note }),
    ...(entry.retired === undefined ? {} : { retired: entry.retired as unknown as JsonObject }),
    ...(entry.deprecated === undefined ? {} : { deprecated: entry.deprecated as unknown as JsonObject }),
  };
}

function deprecatedMatch(entry: CatalogEntry): JsonObject {
  return { id: entry.id, operation: entry.operation, method: entry.method, path: entry.path, deprecated: entry.deprecated as unknown as JsonObject };
}

function pageValid(offset: number, limit: number | undefined): boolean {
  return Number.isSafeInteger(offset) && offset >= 0 && (limit === undefined || Number.isSafeInteger(limit) && limit >= 1);
}

export function createCatalogSearch(entries: readonly CatalogEntry[], labels: CatalogLabels): (dimensions?: JsonValue, offset?: number, limit?: number, filters?: CatalogFilters) => Promise<JsonObject> {
  return async (dimensions, offset = 0, limit, filters = {}) => {
    if (!pageValid(offset, limit)) throw new ApiOperationsError(shared.codes.input_invalid, errors.page_invalid.message);
    const asked = parsedDimensions(dimensions);
    const eligible = filterCatalog(entries, filters);
    const { placed, unheld }: DimensionMatches = asked === undefined ? { placed: eligible, unheld: [] } : matchDimensions(asked.usable, eligible, labels);
    const offered = placed.filter((entry) => entry.deprecated === undefined);
    const withheld = placed.filter((entry) => entry.deprecated !== undefined);
    const matched = [...offered.filter((entry) => entry.retired === undefined), ...offered.filter((entry) => entry.retired !== undefined)];
    const items = matched.slice(offset, limit === undefined ? undefined : offset + limit).map(catalogSummary);
    const next = offset + items.length;
    return {
      ...(asked === undefined ? {} : { dimensions: { ...asked.given } }), filters: { ...filters }, total: matched.length,
      ...(asked === undefined || asked.unused.length === 0 ? {} : { values_not_used: asked.unused.map((value) => ({ ...value, says: search.texts.not_used })) }),
      ...(unheld.length === 0 ? {} : { values_in_no_operation: unheld.map((value) => ({ ...value })) }),
      offset, ...(limit === undefined ? {} : { limit }), items, next_offset: next < matched.length ? next : null,
      ...(withheld.length === 0 ? {} : { deprecated_matches: { says: search.texts.deprecated, operations: withheld.map(deprecatedMatch) } }),
    };
  };
}
