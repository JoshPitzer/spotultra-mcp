import { shared } from "../shared/config.js";
import { isObject } from "../shared/json.js";
import { mapBounded } from "./concurrency.js";
import { catalogConfig } from "./config.js";
import { corpusFile, createCorpusReader, type CorpusReader } from "./reader.js";
import { words } from "./words.js";
import type { CatalogEntry } from "./types.js";

const { dimensions } = catalogConfig.search;

export interface DimensionEntry {
  readonly words: ReadonlySet<string>;
  readonly null: boolean;
}

export type DimensionLabels = ReadonlyMap<string, DimensionEntry>;

export type CatalogLabels = ReadonlyMap<string, DimensionLabels>;

export function valueWords(value: string): ReadonlySet<string> {
  return new Set(words(value));
}

const emptyEntry: DimensionEntry = { words: new Set(), null: false };

function entryOf(given: unknown): DimensionEntry {
  if (!isObject(given)) return emptyEntry;
  return { words: typeof given.words === "string" ? valueWords(given.words) : new Set(), null: given.null === true };
}

function indexed(index: unknown): DimensionLabels {
  const given = isObject(index) && isObject(index.dimensions) ? index.dimensions : {};
  return new Map(dimensions.names.map((name) => {
    return [name, entryOf(given[name])];
  }));
}

async function labelsOf(read: CorpusReader, entry: CatalogEntry): Promise<DimensionLabels> {
  let text: string;
  try {
    text = await read(corpusFile(entry.id, dimensions.index_file), shared.limits.contract_max_bytes);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === dimensions.missing_file_code) return indexed(undefined);
    throw error;
  }
  return indexed(JSON.parse(text));
}

export async function readLabels(root: string, entries: readonly CatalogEntry[]): Promise<CatalogLabels> {
  const read = createCorpusReader(root);
  const labels = await mapBounded(entries, catalogConfig.limits.read_concurrency, (entry) => labelsOf(read, entry));
  return new Map(entries.map((entry, index) => [entry.id, labels[index]!]));
}
