import type { JsonObject } from "../shared/json.js";
import { filterCatalog } from "./search.js";
import type { CatalogEntry, CatalogFilters } from "./types.js";

function ordered(values: Iterable<string>): string[] {
  return [...new Set(values)].sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
}

function group(entries: readonly CatalogEntry[], key: (entry: CatalogEntry) => string): [string, CatalogEntry[]][] {
  return ordered(entries.map(key)).map((value) => [value, entries.filter((entry) => key(entry) === value)]);
}

function counts(entries: readonly CatalogEntry[]): JsonObject {
  const retired = entries.filter((entry) => entry.retired !== undefined).length;
  const deprecated = entries.filter((entry) => entry.deprecated !== undefined).length;
  return { operation_count: entries.length - retired - deprecated, ...(retired === 0 ? {} : { retired_count: retired }), ...(deprecated === 0 ? {} : { deprecated_count: deprecated }) };
}

export function catalogHierarchy(entries: readonly CatalogEntry[], filters?: CatalogFilters): JsonObject {
  const selected = filterCatalog(entries, filters);
  return {
    total: selected.length,
    ...counts(selected),
    providers: group(selected, (entry) => entry.provider).map(([provider, operations]) => ({
      id: provider,
      plane: operations[0]?.plane ?? "",
      ...counts(operations),
      domains: group(operations, (entry) => entry.domain).map(([domain, domainEntries]) => ({
        id: domain,
        ...counts(domainEntries),
        areas: group(domainEntries, (entry) => entry.area).map(([area, areaEntries]) => ({
          id: area,
          ...counts(areaEntries),
          actions: ordered(areaEntries.filter((entry) => entry.retired === undefined && entry.deprecated === undefined).map((entry) => entry.action)),
        })),
      })),
    })),
  };
}
