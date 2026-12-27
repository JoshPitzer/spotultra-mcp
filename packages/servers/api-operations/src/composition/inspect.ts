import { loadApiKin } from "./layers.js";
import { openCorpusCatalog, kinLayerView, sourcesConfig, valueSourceLayerView, type JsonObject } from "@spotultra/server-core";

const { statuses } = sourcesConfig;

interface CorpusInspection {
  readonly valid: boolean;
  readonly operations_usable: boolean;
  readonly operations: number;
  readonly value_sources: JsonObject;
  readonly in_kind?: JsonObject;
  readonly problem?: string;
}

export async function inspectCorpus(root: string): Promise<CorpusInspection> {
  let opened;
  try { opened = await openCorpusCatalog({ corpus_root: root }); }
  catch (error) {
    return { valid: false, operations_usable: false, operations: 0, value_sources: { status: statuses.unavailable }, problem: error instanceof Error ? error.message : String(error) };
  }
  const corpus = await opened.loadSources();
  const { catalog, sources: layer } = corpus;
  const operations = catalog.list();
  const kin = await loadApiKin(corpus);
  const valid = layer.status !== statuses.unavailable && kin.status !== statuses.unavailable;
  const problem = layer.status === statuses.unavailable ? layer.reason : kin.reason;
  return {
    valid, operations_usable: true, operations: operations.length, value_sources: valueSourceLayerView(layer), in_kind: kinLayerView(kin),
    ...(valid || problem === undefined ? {} : { problem }),
  };
}
