import { createOperationCatalog, type OperationCatalog } from "../catalog/index.js";
import type { ServiceDiagnostics } from "../ports/index.js";
import { loadServiceDiagnostics } from "./diagnostics.js";
import { loadLongRunningPolicy } from "./long-running.js";
import { loadValueSources, type ValueSourceLayer } from "../sources/index.js";

interface OperationCorpusInput {
  readonly corpus_root: string;
}

export interface OperationCorpus {
  readonly diagnostics: ServiceDiagnostics;
  readonly catalog: OperationCatalog;
  readonly sources: ValueSourceLayer;
}

export async function openCorpusCatalog(input: OperationCorpusInput) {
  const base = await createOperationCatalog({ root: input.corpus_root });
  const catalog: OperationCatalog = base.list().some(entry => !entry.retired && (entry.long_running || entry.lifecycle_tracking))
    ? { ...base, longRunning: await loadLongRunningPolicy(base) } : base;
  const diagnostics = await loadServiceDiagnostics(catalog.readText);
  async function loadSources(): Promise<OperationCorpus> {
    const sources = await loadValueSources(catalog.readText, catalog.list().filter((entry) => entry.retired === undefined).map((entry) => ({ id: entry.id, plane: entry.plane, reference_id: entry.reference_id })));
    return Object.freeze({ catalog, sources, diagnostics });
  }
  return { loadSources };
}

export async function loadOperationCorpus(input: OperationCorpusInput): Promise<OperationCorpus> {
  const catalog = await openCorpusCatalog(input);
  return catalog.loadSources();
}
