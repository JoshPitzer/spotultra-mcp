import { canonicalJson, isObject, KEYS, requestAddress, rowsOf, sameJson, shared, sourcesConfig, type JsonObject, type JsonValue } from "@spotultra/server-core";
import { serverConfig } from "./config.js";

const sources = serverConfig.form.value_sources;
const keyedFields: Readonly<Record<string, string>> = { [KEYS.paging]: sources.pagings, [KEYS.context]: sources.contexts, [KEYS.meanings]: sources.meaning_lists, [KEYS.reason]: sources.reasons };
const { location_separator: locationSeparator } = shared.addresses;

function repeatable(key: string, entry: JsonValue): boolean {
  return Object.hasOwn(keyedFields, key) && (Array.isArray(entry) || isObject(entry) || typeof entry === "string");
}

export type RequiredOf = (key: string) => boolean | undefined;

interface Mention {
  readonly id: string;
  readonly value: JsonObject;
  readonly within: ReadonlySet<string>;
}

function membersByInput(members: readonly JsonObject[], requiredOf: RequiredOf): JsonObject {
  return Object.fromEntries(members.map(({ [KEYS.member]: member, ...entry }) => {
    const at = typeof member === "string" ? requestAddress(member) : undefined;
    const required = at === undefined ? undefined : requiredOf(at.location + locationSeparator + at.path);
    const { [KEYS.required]: stated, ...rest } = entry;
    return [String(member), sameJson(stated, required) ? rest : entry];
  }));
}

function operationOf(value: JsonObject): string | undefined {
  const id = value[KEYS.operation];
  return typeof id === "string" ? id : undefined;
}

function mentions(value: JsonValue, within: ReadonlySet<string>, found: Mention[]): Mention[] {
  if (Array.isArray(value)) for (const entry of value) mentions(entry, within, found);
  else if (isObject(value)) {
    const id = operationOf(value);
    if (id !== undefined) found.push({ id, value, within });
    const inner = id === undefined ? within : new Set([...within, id]);
    for (const entry of Object.values(value)) mentions(entry, inner, found);
  }
  return found;
}

function sharedFields([first, ...others]: readonly JsonObject[]): readonly string[] {
  return first === undefined || others.length === 0 ? [] : Object.keys(first).filter((key) => key !== KEYS.operation && others.every((other) => Object.hasOwn(other, key) && sameJson(other[key], first[key])));
}

function lifted(view: JsonObject, stated: JsonObject): { readonly view: JsonObject; readonly stated: JsonObject } | undefined {
  const found = mentions([view, stated], new Set(), []);
  const groups = new Map<string, Mention[]>();
  for (const mention of found) groups.set(mention.id, [...groups.get(mention.id) ?? [], mention]);
  const common = new Map([...groups].map(([id, group]) => [id, sharedFields(group.map((mention) => mention.value))] as const).filter(([, keys]) => keys.length > 0));
  const outermost = new Map([...common].filter(([id]) => groups.get(id)!.every((mention) => [...mention.within].every((outer) => !common.has(outer)))));
  if (outermost.size === 0) return undefined;
  const rebuilt = (value: JsonValue): JsonValue => {
    if (Array.isArray(value)) return value.map(rebuilt);
    if (!isObject(value)) return value;
    const id = operationOf(value);
    const moved = id === undefined ? [] : outermost.get(id) ?? [];
    return Object.fromEntries(Object.entries(value).filter(([key]) => !moved.includes(key)).map(([key, entry]) => [key, rebuilt(entry)]));
  };
  const additions = Object.fromEntries([...outermost].map(([id, keys]) => { const first = groups.get(id)![0]!.value; return [id, Object.fromEntries(keys.map((key) => [key, rebuilt(first[key]!)]))]; }));
  const kept = Object.fromEntries(Object.entries(stated).map(([id, fields]) => [id, rebuilt(fields)]));
  return { view: Object.fromEntries(Object.entries(view).map(([key, entry]) => [key, rebuilt(entry)])), stated: { ...kept, ...Object.fromEntries(Object.entries(additions).map(([id, fields]) => [id, { ...(isObject(kept[id]) ? kept[id] : {}), ...fields }])) } };
}

function withReferences(view: JsonObject): JsonObject {
  const none: JsonObject = {};
  let current = { view, stated: none };
  for (let next = lifted(current.view, current.stated); next !== undefined; next = lifted(current.view, current.stated)) current = next;
  return Object.keys(current.stated).length === 0 ? view : { ...current.view, [sources.source_operations]: current.stated };
}

function keyedValues(value: JsonValue, found: Map<string, Map<string, number>>): Map<string, Map<string, number>> {
  if (Array.isArray(value)) for (const entry of value) keyedValues(entry, found);
  else if (isObject(value)) {
    for (const [key, entry] of Object.entries(value)) {
      if (repeatable(key, entry)) {
        const counts = found.get(key) ?? new Map<string, number>();
        const identity = canonicalJson(entry);
        found.set(key, counts.set(identity, (counts.get(identity) ?? 0) + 1));
      }
      keyedValues(entry, found);
    }
  }
  return found;
}

function withKeyedFields(view: JsonObject): JsonObject {
  const counts = keyedValues(view, new Map());
  const tables = new Map<string, Map<string, { readonly key: number; readonly value: JsonValue }>>();
  const rebuilt = (value: JsonValue): JsonValue => {
    if (Array.isArray(value)) return value.map(rebuilt);
    if (!isObject(value)) return value;
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => {
      const identity = repeatable(key, entry) ? canonicalJson(entry) : undefined;
      if (identity === undefined || (counts.get(key)?.get(identity) ?? 0) < sources.keyed_min_uses) return [key, rebuilt(entry)];
      const table = tables.get(key) ?? new Map<string, { readonly key: number; readonly value: JsonValue }>();
      tables.set(key, table);
      const known = table.get(identity) ?? { key: table.size + 1, value: rebuilt(entry) };
      table.set(identity, known);
      return [key, known.key];
    }));
  };
  const shown = Object.fromEntries(Object.entries(view).map(([key, entry]) => [key, rebuilt(entry)]));
  return { ...shown, ...Object.fromEntries([...tables].map(([field, table]) => [keyedFields[field]!, Object.fromEntries([...table.values()].map((entry) => [String(entry.key), entry.value]))])) };
}

function alikeRuns(entries: readonly JsonObject[]): JsonObject[][] {
  const runs: { readonly facts: JsonObject; readonly entries: JsonObject[] }[] = [];
  for (const entry of entries) {
    const { [KEYS.operation]: _operation, ...facts } = entry;
    const last = runs.at(-1);
    if (last !== undefined && sameJson(last.facts, facts)) last.entries.push(entry);
    else runs.push({ facts, entries: [entry] });
  }
  return runs.map((run) => run.entries);
}

function withGroupedOperations(value: JsonValue): JsonValue {
  if (isObject(value)) return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, withGroupedOperations(entry)]));
  if (!Array.isArray(value)) return value;
  const entries = value.map(withGroupedOperations);
  if (!entries.every((entry): entry is JsonObject => isObject(entry) && operationOf(entry) !== undefined)) return entries;
  return alikeRuns(entries).flatMap((run) => {
    if (run.length < sources.keyed_min_uses) return run;
    const { [KEYS.operation]: _operation, ...facts } = run[0]!;
    return [{ [KEYS.operations]: run.map((entry) => entry[KEYS.operation]!), ...facts }];
  });
}

export function valueSourcesView(value: JsonValue, requiredOf: RequiredOf): JsonValue {
  if (!isObject(value) || value[sources.status] !== sourcesConfig.statuses.available) return value;
  const keyed = Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, key === KEYS.members ? membersByInput(rowsOf(entry), requiredOf) : entry]));
  return withGroupedOperations(withKeyedFields(withReferences(keyed)));
}
