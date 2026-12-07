import type { JsonObject } from "../shared/json.js";
import { shared } from "../shared/config.js";
import { ApiOperationsError } from "../shared/errors.js";
import { catalogConfig } from "./config.js";
import { corpusFile, decodeText, readCorpusBytes } from "./reader.js";
import { parseDeprecated, type DeprecatedRecord } from "./deprecated.js";
import { parseRetired, type RetiredRecord } from "./retired.js";

const { errors } = catalogConfig;
const inventory = catalogConfig.indexes.inventory as { readonly [K in keyof typeof catalogConfig.indexes.inventory]: K };
const routing = catalogConfig.indexes.routing as { readonly [K in keyof typeof catalogConfig.indexes.routing]: K };

const layout = shared.corpus;

export interface OperationReference {
  readonly provider: string;
  readonly reference_id: string;
  readonly retired?: RetiredRecord;
  readonly deprecated?: DeprecatedRecord;
}

export interface InventoryReference {
  readonly provider: string;
  readonly reference_id: string;
  readonly retired: unknown;
  readonly deprecated: unknown;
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

export async function readSelectors(root: string, providers: ReadonlyMap<string, string>): Promise<Map<string, JsonObject>> {
  const index = await readIndex<RoutingIndex>(root, layout.routing_index);
  const selectors = new Map<string, JsonObject>();
  for (const entry of index[routing.entries]) {
    const provider = providers.get(entry[routing.plane]) ?? entry[routing.plane];
    for (const option of entry[routing.options] ?? []) {
      selectors.set(corpusFile(provider, option[routing.id]), { flag: entry[routing.flag] ?? null, value: option[routing.value] ?? null });
    }
    for (const option of entry[routing.selector_options] ?? []) {
      selectors.set(corpusFile(provider, option[routing.id]), { conditions: option[routing.conditions] ?? [] });
    }
  }
  return selectors;
}
