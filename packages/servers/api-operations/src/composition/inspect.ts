import { createOperationCatalog } from "../catalog/index.js";
import { inventoryOf, readInventory, type InventoryIndex } from "../catalog/indexes.js";
import { corpusFile } from "../catalog/reader.js";
import { shared } from "../shared/config.js";
import type { JsonObject } from "../shared/json.js";
import { sourcesConfig } from "../sources/config.js";
import { gapLayerView, kinLayerView, loadGaps, loadKin, loadValueSources, valueSourceLayerView } from "../sources/index.js";

export interface CorpusInspection {
  readonly valid: boolean;
  readonly operations: number;
  readonly schema_version: string | null;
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
  let catalog;
  try { catalog = await createOperationCatalog({ root }); }
  catch (error) {
    return { valid: false, operations: 0, schema_version: null, value_sources: { status: "unavailable" }, problem: error instanceof Error ? error.message : String(error) };
  }
  const operations = catalog.list();
  const layer = await loadValueSources(catalog.readText, operations.filter((entry) => entry.retired === undefined).map((entry) => ({ id: entry.id, plane: entry.plane, reference_id: entry.reference_id })));
  const kin = await loadKin(catalog.readText, operations.map((entry) => ({ id: entry.id, effect: entry.effect, retired: entry.retired !== undefined })), layer);
  const gaps = await loadGaps(catalog.readText, operations.map((entry) => ({ id: entry.id, retired: entry.retired !== undefined })));
  const valid = layer.status !== "unavailable" && kin.status !== "unavailable" && gaps.status !== "unavailable";
  const problem = layer.status === "unavailable" ? layer.reason : kin.status === "unavailable" ? kin.reason : gaps.reason;
  return {
    valid, operations: operations.length, schema_version: layer.schema_version ?? null, value_sources: valueSourceLayerView(layer), in_kind: kinLayerView(kin), capability_gaps: gapLayerView(gaps),
    ...(valid || problem === undefined ? {} : { problem }),
  };
}

export type CorpusTextReader = (relativePath: string) => Promise<string>;

export interface CorpusRevision {
  readonly operations: readonly string[];
  readonly retired: readonly string[];
  readonly schema_version: string | null;
  readonly schema_supported: boolean;
  readonly supported_versions: readonly string[];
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
  const rules = await readJson(read, sourcesConfig.layout.rules_file);
  const version = (rules as { readonly schema_version?: unknown } | undefined)?.schema_version;
  const schema_version = typeof version === "string" ? version : null;
  const supported = sourcesConfig.shape.schema_versions;
  return { operations, retired, schema_version, schema_supported: schema_version !== null && supported.includes(schema_version), supported_versions: [...supported] };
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
