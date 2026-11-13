import type { JsonObject } from "../shared/json.js";
import { filterCatalog } from "./search.js";
import type { CatalogEntry, CatalogFilters } from "./types.js";

function ordered(values: Iterable<string>): string[] {
  return [...new Set(values)].sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
}

function group(entries: readonly CatalogEntry[], key: (entry: CatalogEntry) => string): [string, CatalogEntry[]][] {
  return ordered(entries.map(key)).map((value) => [value, entries.filter((entry) => key(entry) === value)]);
}

export function catalogHierarchy(entries: readonly CatalogEntry[], filters?: CatalogFilters): JsonObject {
  const selected = filterCatalog(entries, filters);
  return {
    total: selected.length,
    providers: group(selected, (entry) => entry.provider).map(([provider, operations]) => ({
      id: provider,
      plane: operations[0]?.plane ?? "",
      operation_count: operations.length,
      domains: group(operations, (entry) => entry.domain).map(([domain, domainEntries]) => ({
        id: domain,
        operation_count: domainEntries.length,
        areas: group(domainEntries, (entry) => entry.area).map(([area, areaEntries]) => ({
          id: area,
          operation_count: areaEntries.length,
          actions: ordered(areaEntries.map((entry) => entry.action)),
        })),
      })),
    })),
  };
}
