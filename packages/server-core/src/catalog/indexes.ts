import type { JsonObject } from "../shared/json.js";
import { shared } from "../shared/config.js";
import { ApiOperationsError } from "../shared/errors.js";
import { catalogConfig } from "./config.js";
import { corpusFile, decodeText, readCorpusBytes } from "./reader.js";
import { parseDeprecated, type DeprecatedRecord } from "./deprecated.js";
import { parseRetired, type RetiredRecord } from "./retired.js";

const { errors } = catalogConfig;
const inventory = catalogConfig.indexes.inventory as { readonly [K in keyof typeof catalogConfig.indexes.inventory]: K };

const layout = shared.corpus;

export interface OperationReference {
  readonly provider: string;
  readonly reference_id: string;
  readonly retired?: RetiredRecord;
  readonly deprecated?: DeprecatedRecord;
}

interface InventoryReference {
  readonly provider: string;
  readonly reference_id: string;
  readonly retired: unknown;
  readonly deprecated: unknown;
}

export interface InventoryIndex {
  readonly ids: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
}

async function readIndex<T>(root: string, file: string): Promise<T> {
  const path = file;
  try {
    return JSON.parse(decodeText(await readCorpusBytes(root, path))) as T;
  } catch (error) {
    if (error instanceof ApiOperationsError) throw error;
    throw new ApiOperationsError(errors.index_unreadable.code, errors.index_unreadable.message_parts.join(path));
  }
}

export function inventoryOf(index: InventoryIndex): InventoryReference[] {
  return Object.entries(index[inventory.ids]).flatMap(([provider, ids]) => Object.entries(ids).map(([reference_id, entry]) => ({
    provider, reference_id, retired: (entry as Readonly<Record<string, unknown>> | null)?.[inventory.retired], deprecated: (entry as Readonly<Record<string, unknown>> | null)?.[inventory.deprecated],
  })));
}

export async function readInventory(root: string): Promise<OperationReference[]> {
  const index = await readIndex<InventoryIndex>(root, layout.inventory_index);
  return inventoryOf(index).map(({ provider, reference_id, retired, deprecated }) => {
    const file = corpusFile(provider, reference_id);
    const marked = parseDeprecated(file, deprecated, retired);
    const record = parseRetired(file, retired);
    return { provider, reference_id, ...(record === undefined ? {} : { retired: record }), ...(marked === undefined ? {} : { deprecated: marked }) };
  });
}
