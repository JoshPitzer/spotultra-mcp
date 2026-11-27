import { loadApiLayers } from "./layers.js";
import { corpusFile, openCorpusCatalog, gapLayerView, inventoryOf, kinLayerView, readInventory, shared, sourcesConfig, valueSourceLayerView, type InventoryIndex, type JsonObject } from "@spotultra/server-core";

const { statuses } = sourcesConfig;

export interface CorpusInspection {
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
  return [shared.corpus.inventory_index, shared.corpus.routing_index, sourcesConfig.layout.rules_file, sourcesConfig.layout.kin_file, sourcesConfig.layout.gaps_file, shared.corpus.enum_directory, ...planes];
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

export type CorpusTextReader = (relativePath: string) => Promise<string>;

export interface CorpusRevision {
  readonly operations: readonly string[];
  readonly retired: readonly string[];
}

export interface CorpusChange {
  readonly added: readonly string[];
  readonly removed: readonly string[];
  readonly changed: readonly string[];
  readonly retired: readonly string[];
}

async function readJson(read: CorpusTextReader, path: string): Promise<unknown> {
  try { return JSON.parse(await read(path)) as unknown; }
  catch { return undefined; }
}

export async function corpusRevision(read: CorpusTextReader): Promise<CorpusRevision> {
  const index = await readJson(read, shared.corpus.inventory_index);
  let references: ReturnType<typeof inventoryOf> = [];
  try { references = inventoryOf(index as InventoryIndex); }
  catch { references = []; }
  const operations = references.map((reference) => corpusFile(reference.provider, reference.reference_id)).sort();
  const retired = references.filter((reference) => reference.retired !== undefined).map((reference) => corpusFile(reference.provider, reference.reference_id)).sort();
  return { operations, retired };
}

export function corpusChange(before: CorpusRevision, after: CorpusRevision, changedPaths: readonly string[]): CorpusChange {
  const was = new Set(before.operations);
  const now = new Set(after.operations);
  const wasRetired = new Set(before.retired);
  const touched = new Set(changedPaths.map((path) => {
    const [plane = "", reference = ""] = path.split(shared.paths.separator);
    return corpusFile(plane, reference);
  }));
  return {
    added: after.operations.filter((id) => !was.has(id)),
    removed: before.operations.filter((id) => !now.has(id)),
    changed: after.operations.filter((id) => was.has(id) && touched.has(id) && !(after.retired.includes(id) && !wasRetired.has(id))),
    retired: after.retired.filter((id) => was.has(id) && !wasRetired.has(id)),
  };
}
