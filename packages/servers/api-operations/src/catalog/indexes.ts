import type { JsonObject } from "../shared/json.js";
import { shared } from "../shared/config.js";
import { ApiOperationsError } from "../shared/errors.js";
import { catalogConfig } from "./config.js";
import { corpusFile, decodeText, readCorpusBytes } from "./reader.js";
import { parseRetired, type RetiredRecord } from "./retired.js";

const { errors } = catalogConfig;

const layout = shared.corpus;

export interface OperationReference {
  readonly provider: string;
  readonly reference_id: string;
  readonly retired?: RetiredRecord;
}

export interface InventoryReference {
  readonly provider: string;
  readonly reference_id: string;
  readonly retired: unknown;
}

export interface InventoryIndex {
  readonly ids: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
}

interface RoutingOption {
  readonly id: string;
  readonly value?: string | null;
  readonly conditions?: JsonObject[];
}

interface RoutingEntry {
  readonly plane: string;
  readonly flag?: string;
  readonly options?: readonly RoutingOption[];
  readonly selector_options?: readonly RoutingOption[];
}

interface RoutingIndex {
  readonly entries: readonly RoutingEntry[];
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
  return Object.entries(index.ids).flatMap(([provider, ids]) => Object.entries(ids).map(([reference_id, entry]) => ({
    provider, reference_id, retired: (entry as { readonly retired?: unknown } | null)?.retired,
  })));
}

export async function readInventory(root: string): Promise<OperationReference[]> {
  const index = await readIndex<InventoryIndex>(root, layout.inventory_index);
  return inventoryOf(index).map(({ provider, reference_id, retired }) => {
    const record = parseRetired(corpusFile(provider, reference_id), retired);
    return record === undefined ? { provider, reference_id } : { provider, reference_id, retired: record };
  });
}

export async function readSelectors(root: string, providers: ReadonlyMap<string, string>): Promise<Map<string, JsonObject>> {
  const index = await readIndex<RoutingIndex>(root, layout.routing_index);
  const selectors = new Map<string, JsonObject>();
  for (const entry of index.entries) {
    const provider = providers.get(entry.plane) ?? entry.plane;
    for (const option of entry.options ?? []) {
      selectors.set(corpusFile(provider, option.id), { flag: entry.flag ?? null, value: option.value ?? null });
    }
    for (const option of entry.selector_options ?? []) {
      selectors.set(corpusFile(provider, option.id), { conditions: option.conditions ?? [] });
    }
  }
  return selectors;
}
