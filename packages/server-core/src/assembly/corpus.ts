import { createOperationCatalog, type OperationCatalog } from "../catalog/index.js";
import { loadValueSources, type ValueSourceLayer } from "../sources/index.js";

interface OperationCorpusInput {
  readonly corpus_root: string;
}

export interface OperationCorpus {
  readonly catalog: OperationCatalog;
  readonly sources: ValueSourceLayer;
}

export async function openCorpusCatalog(input: OperationCorpusInput) {
  const catalog = await createOperationCatalog({ root: input.corpus_root });
  async function loadSources(): Promise<OperationCorpus> {
    const sources = await loadValueSources(catalog.readText, catalog.list().filter((entry) => entry.retired === undefined).map((entry) => ({ id: entry.id, plane: entry.plane, reference_id: entry.reference_id })));
    return Object.freeze({ catalog, sources });
  }
  return { loadSources };
}

export async function loadOperationCorpus(input: OperationCorpusInput): Promise<OperationCorpus> {
  const catalog = await openCorpusCatalog(input);
  return catalog.loadSources();
}
