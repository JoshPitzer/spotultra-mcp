import { createOperationCatalog, type OperationCatalog } from "../catalog/index.js";
import { shared } from "../shared/config.js";
import { isLoaded, KEYS, loadValueSources, type ValueSourceLayer } from "../sources/index.js";

export interface OperationCorpusInput {
  readonly corpus_root: string;
}

export interface OperationCorpus {
  readonly catalog: OperationCatalog;
  readonly sources: ValueSourceLayer;
}

export async function openCorpusCatalog(input: OperationCorpusInput) {
  let names: readonly { readonly name: string; readonly value: string }[] = [];
  const catalog = await createOperationCatalog({ root: input.corpus_root, names: () => names });
  async function loadSources(): Promise<OperationCorpus> {
    const sources = await loadValueSources(catalog.readText, catalog.list().filter((entry) => entry.retired === undefined).map((entry) => ({ id: entry.id, plane: entry.plane, reference_id: entry.reference_id })));
    const named = new Map<string, { name: string; value: string }>();
    for (const entry of catalog.list()) {
      const loaded = sources.operation(entry.id);
      if (!isLoaded(loaded)) continue;
      const meanings = [...loaded.document[KEYS.members].map((member) => member[KEYS.meanings]), ...(loaded.document[KEYS.lists] ?? []).flatMap((list) => list[KEYS.conditions].map((condition) => condition[KEYS.meanings]))];
      for (const map of meanings) for (const [value, list] of Object.entries(map ?? {})) for (const name of list) named.set(value + shared.paths.separator + name, { name, value });
    }
    names = [...named.values()];
    return Object.freeze({ catalog, sources });
  }
  return { loadSources };
}

export async function loadOperationCorpus(input: OperationCorpusInput): Promise<OperationCorpus> {
  const catalog = await openCorpusCatalog(input);
  return catalog.loadSources();
}
