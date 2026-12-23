import { shared } from "../shared/config.js";
import { ApiOperationsError } from "../shared/errors.js";
import { mapBounded } from "./concurrency.js";
import { catalogConfig } from "./config.js";
import { describeEntry } from "./describe.js";
import { deriveEntry } from "./entry.js";
import { catalogHierarchy } from "./hierarchy.js";
import { readInventory } from "./indexes.js";
import { createCorpusReader } from "./reader.js";
import { deprecatedViews } from "./deprecated.js";
import { retiredViews } from "./retired.js";
import { loadPermissions } from "./permissions.js";
import { readLabels } from "./labels.js";
import { resolveReference } from "./request-line.js";
import { createCatalogSearch } from "./search.js";
import type { CatalogEntry, CatalogFilters, OperationCatalog } from "./types.js";

async function loadEntries(root: string): Promise<CatalogEntry[]> {
  const references = await readInventory(root);
  const derived = await mapBounded(references, catalogConfig.limits.read_concurrency, (reference) => deriveEntry(root, reference));
  const records = new Map(references.map((reference, index) => [derived[index]!.id, reference]));
  const marked = derived.map(({ id, operation, method, path, summary }) => {
    const { retired, deprecated } = records.get(id)!;
    return { id, operation, method, path, summary, ...(retired === undefined ? {} : { retired }), ...(deprecated === undefined ? {} : { deprecated }) };
  });
  const views = retiredViews(marked);
  const notices = deprecatedViews(marked);
  return derived.map((entry) => {
    const retired = views.get(entry.id);
    const deprecated = notices.get(entry.id);
    return { ...entry, ...(retired === undefined ? {} : { retired }), ...(deprecated === undefined ? {} : { deprecated }) };
  });
}

export async function createOperationCatalog(input: { readonly root: string }): Promise<OperationCatalog> {
  const readText = createCorpusReader(input.root);
  const entries = await loadPermissions(readText, await loadEntries(input.root));
  const labels = await readLabels(input.root, entries);
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  function entry(id: string): CatalogEntry {
    const found = byId.get(id);
    if (!found) throw new ApiOperationsError(shared.codes.operation_not_found, catalogConfig.errors.not_found.message);
    return found;
  }
  return {
    search: createCatalogSearch(entries, labels),
    hierarchy: (filters?: CatalogFilters) => catalogHierarchy(entries, filters),
    describe: (id: string) => describeEntry(entry(id), readText),
    entry,
    resolve: (reference: string) => resolveReference(entries, reference),
    readText,
    list: () => entries,
  };
}
