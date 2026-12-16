import { loadApiLayers } from "./layers.js";
import { openCorpusCatalog, gapLayerView, kinLayerView, readInventory, shared, sourcesConfig, valueSourceLayerView, type JsonObject } from "@spotultra/server-core";

const { statuses } = sourcesConfig;

interface CorpusInspection {
  readonly valid: boolean;
  readonly operations_usable: boolean;
  readonly operations: number;
  readonly value_sources: JsonObject;
  readonly in_kind?: JsonObject;
  readonly capability_gaps?: JsonObject;
  readonly problem?: string;
}

export function corpusIndexFile(): string {
  return shared.corpus.inventory_index;
}

export async function corpusContent(root: string): Promise<readonly string[]> {
  const planes = [...new Set((await readInventory(root)).map((reference) => reference.provider))].sort();
  return [shared.corpus.inventory_index, shared.corpus.routing_index, shared.corpus.cli_bindings,
    shared.corpus.cli_deployment, shared.corpus.cli_schedules, shared.corpus.cli_responses, shared.corpus.cli_queries, shared.corpus.service_errors,
    sourcesConfig.layout.rules_file, sourcesConfig.layout.kin_file, sourcesConfig.layout.gaps_file, shared.corpus.enum_directory, ...planes];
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
  const { kin, gaps } = await loadApiLayers(corpus);
  const valid = layer.status !== statuses.unavailable && kin.status !== statuses.unavailable && gaps.status !== statuses.unavailable;
  const problem = layer.status === statuses.unavailable ? layer.reason : kin.status === statuses.unavailable ? kin.reason : gaps.reason;
  return {
    valid, operations_usable: true, operations: operations.length, value_sources: valueSourceLayerView(layer), in_kind: kinLayerView(kin), capability_gaps: gapLayerView(gaps),
    ...(valid || problem === undefined ? {} : { problem }),
  };
}
