import { KEYS, isIdentitySource, isLoaded, type CatalogEntry, type JsonObject, type RuntimeSource, type ValueMember, type ValueSourceLayer } from "@spotultra/server-core";
import { valueKinds } from "./codes.js";
import { lookupSources } from "./lookup-sources.js";

interface Link {
  readonly id: string;
  readonly input: string;
  readonly for?: string;
}

interface ChainIndex {
  readonly entries: ReadonlyMap<string, CatalogEntry>;
  readonly producedFor: ReadonlyMap<string, readonly Link[]>;
}

const indexes = new WeakMap<ValueSourceLayer, WeakMap<readonly CatalogEntry[], ChainIndex>>();

function offered(entry: CatalogEntry | undefined): entry is CatalogEntry {
  return entry !== undefined && entry.retired === undefined && entry.deprecated === undefined;
}

function members(layer: ValueSourceLayer, id: string): readonly ValueMember[] {
  const loaded = layer.operation(id);
  return isLoaded(loaded) ? loaded.document[KEYS.members] : [];
}

function producer(member: ValueMember): string | undefined {
  if (!member[KEYS.required] || member[KEYS.kind] !== valueKinds.runtime) return undefined;
  return (member[KEYS.source] as RuntimeSource | undefined)?.[KEYS.produced_by];
}

function indexOf(layer: ValueSourceLayer, entries: readonly CatalogEntry[]): ChainIndex {
  const byLayer = indexes.get(layer) ?? new WeakMap<readonly CatalogEntry[], ChainIndex>();
  indexes.set(layer, byLayer);
  const known = byLayer.get(entries);
  if (known !== undefined) return known;
  const producedFor = new Map<string, Link[]>();
  for (const entry of entries) {
    if (!offered(entry)) continue;
    for (const member of members(layer, entry.id)) {
      const from = producer(member);
      if (from === undefined || from === entry.id) continue;
      const taken = producedFor.get(from) ?? [];
      if (!taken.some((link) => link.id === entry.id)) taken.push({ id: entry.id, input: member[KEYS.member] });
      producedFor.set(from, taken);
    }
  }
  const index = { entries: new Map(entries.map((entry) => [entry.id, entry])), producedFor };
  byLayer.set(entries, index);
  return index;
}

function sources(layer: ValueSourceLayer, index: ChainIndex, id: string): readonly Link[] {
  const found: Link[] = [];
  const seen = new Set([id]);
  const queue = [id];
  for (let at = 0; at < queue.length; at += 1) {
    const consumer = queue[at]!;
    for (const member of members(layer, consumer)) {
      const source = member[KEYS.source];
      if (!member[KEYS.required] || member[KEYS.kind] !== valueKinds.identity || !isIdentitySource(source)) continue;
      const supplier = source[KEYS.operation];
      if (seen.has(supplier) || !offered(index.entries.get(supplier))) continue;
      seen.add(supplier);
      queue.push(supplier);
      found.push({ id: supplier, input: member[KEYS.member], ...(consumer === id ? {} : { for: consumer }) });
    }
  }
  return found;
}

function view(index: ChainIndex, link: Link): JsonObject {
  const { operation, method, path } = index.entries.get(link.id)!;
  return {
    id: link.id, operation, method, path,
    input: link.input,
    ...(link.for === undefined ? {} : { for: link.for }),
  };
}

export async function operationChain(layer: ValueSourceLayer, entries: readonly CatalogEntry[], id: string, enabled: (operation: string) => Promise<boolean>): Promise<JsonObject> {
  const index = indexOf(layer, entries);
  const needed = sources(layer, index, id);
  const next = index.producedFor.get(id) ?? [];
  const byName: string[] = [];
  for (const member of members(layer, id)) {
    const lookup = member[KEYS.lookup];
    if (lookup === undefined) continue;
    const usable = await Promise.all(lookupSources(lookup).map((source) => enabled(source[KEYS.operation])));
    if (usable.some(Boolean)) byName.push(member[KEYS.member]);
  }
  return {
    ...(needed.length === 0 ? {} : { sources: needed.map((link) => view(index, link)) }),
    ...(byName.length === 0 ? {} : { by_name: byName }),
    ...(next.length === 0 ? {} : { produced_for: next.map((link) => view(index, link)) }),
  };
}
