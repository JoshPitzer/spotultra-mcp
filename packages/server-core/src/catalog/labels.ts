import { shared } from "../shared/config.js";
import { isObject } from "../shared/json.js";
import { mapBounded } from "./concurrency.js";
import { catalogConfig } from "./config.js";
import { corpusFile, createCorpusReader, type CorpusReader } from "./reader.js";
import { valueWords } from "./words.js";
import type { CatalogEntry } from "./types.js";

const { dimensions } = catalogConfig.search;
const keys = dimensions.index_keys;

interface DimensionEntry {
  readonly values: readonly ReadonlySet<string>[];
  readonly null: boolean;
}

export type DimensionLabels = ReadonlyMap<string, DimensionEntry>;

export type CatalogLabels = ReadonlyMap<string, DimensionLabels>;

const emptyEntry: DimensionEntry = { values: [], null: false };

function entryOf(given: unknown): DimensionEntry {
  if (!isObject(given)) return emptyEntry;
  const listed = given[keys.values];
  const phrases = Array.isArray(listed) ? listed : [];
  const values = phrases.filter((value): value is string => typeof value === "string").map(valueWords).filter((value) => value.size > 0);
  return { values, null: given[keys.null] === true };
}

function indexed(index: unknown): DimensionLabels {
  const stored = isObject(index) ? index[keys.dimensions] : undefined;
  const given = isObject(stored) ? stored : {};
  return new Map(dimensions.names.map((name) => [name, entryOf(given[name])]));
}

async function labelsOf(read: CorpusReader, entry: CatalogEntry): Promise<DimensionLabels> {
  let text: string;
  try {
    text = await read(corpusFile(entry.id, dimensions.index_file), catalogConfig.limits.index_max_bytes);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === shared.files.missing_file_code) return indexed(undefined);
    throw error;
  }
  return indexed(JSON.parse(text));
}

export async function readLabels(root: string, entries: readonly CatalogEntry[]): Promise<CatalogLabels> {
  const read = createCorpusReader(root);
  const labels = await mapBounded(entries, catalogConfig.limits.read_concurrency, (entry) => labelsOf(read, entry));
  return new Map(entries.map((entry, index) => [entry.id, labels[index]!]));
}
