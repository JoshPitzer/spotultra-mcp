import { shared } from "../shared/config.js";
import { ApiOperationsError } from "../shared/errors.js";
import { mapBounded } from "./concurrency.js";
import { catalogConfig } from "./config.js";
import { describeEntry } from "./describe.js";
import { deriveEntry } from "./entry.js";
import { catalogHierarchy } from "./hierarchy.js";
import { readInventory, readSelectors } from "./indexes.js";
import { createCorpusReader } from "./reader.js";
import { createCatalogSearch } from "./search.js";
import type { CatalogEntry, CatalogFilters, OperationCatalog } from "./types.js";

async function loadEntries(root: string): Promise<CatalogEntry[]> {
  const derived = await mapBounded(await readInventory(root), catalogConfig.limits.read_concurrency, (reference) => deriveEntry(root, reference));
  const selectors = await readSelectors(root, new Map(derived.map((entry) => [entry.plane, entry.provider])));
  return derived.map((entry) => {
    const selector = selectors.get(entry.id);
    return selector === undefined ? entry : { ...entry, selector };
  });
}

export async function createOperationCatalog(input: { readonly root: string }): Promise<OperationCatalog> {
  const entries = await loadEntries(input.root);
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const readText = createCorpusReader(input.root);
  function entry(id: string): CatalogEntry {
    const found = byId.get(id);
    if (!found) throw new ApiOperationsError(shared.codes.operation_not_found, catalogConfig.errors.not_found.message);
    return found;
  }
  return {
    search: createCatalogSearch(entries),
    hierarchy: (filters?: CatalogFilters) => catalogHierarchy(entries, filters),
    describe: (id: string) => describeEntry(entry(id), readText),
    entry,
    readText,
    list: () => entries,
  };
}
