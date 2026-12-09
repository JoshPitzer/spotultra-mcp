import { shared } from "../shared/config.js";
import { inventoryOf, type InventoryIndex } from "./indexes.js";
import { corpusFile } from "./reader.js";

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
