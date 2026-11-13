import type { JsonObject } from "../shared/json.js";
import { shared } from "../shared/config.js";
import { corpusFile, decodeText, readCorpusBytes } from "./reader.js";

const layout = shared.corpus;

export interface OperationReference {
  readonly provider: string;
  readonly reference_id: string;
}

interface InventoryIndex {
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
  return JSON.parse(decodeText(await readCorpusBytes(root, corpusFile(layout.dataset_directory, file)))) as T;
}

export async function readInventory(root: string): Promise<OperationReference[]> {
  const index = await readIndex<InventoryIndex>(root, layout.inventory_index);
  return Object.entries(index.ids).flatMap(([provider, ids]) => Object.keys(ids).map((reference_id) => ({ provider, reference_id })));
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
