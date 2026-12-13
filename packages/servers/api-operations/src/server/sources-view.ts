import { canonicalJson, isObject, KEYS, requestAddress, shared, sourcesConfig, type JsonObject, type JsonValue } from "@spotultra/server-core";
import { serverConfig } from "./config.js";
import { objects, same } from "./json-shape.js";

const sources = serverConfig.form.value_sources;
const references: Readonly<Record<string, string>> = sources.references;
const keyedFields: Readonly<Record<string, string>> = sources.keyed;
const { location_separator: locationSeparator } = shared.addresses;

export type RequiredOf = (key: string) => boolean | undefined;

type Keyed = Map<string, { readonly key: number; readonly value: JsonValue }>;

function membersByInput(members: readonly JsonObject[], requiredOf: RequiredOf): JsonValue {
  if (new Set(members.map((entry) => entry[KEYS.member])).size !== members.length) return [...members];
  return Object.fromEntries(members.map(({ [KEYS.member]: member, ...entry }) => {
    const at = typeof member === "string" ? requestAddress(member) : undefined;
    const required = at === undefined ? undefined : requiredOf(at.location + locationSeparator + at.path);
    const { [KEYS.required]: stated, ...shown } = entry;
    return [String(member), same(stated, required) ? shown : entry];
  }));
}

function referenceOf(value: JsonObject, field: string): string | undefined {
  const id = value[field];
  return typeof id === "string" || typeof id === "number" ? String(id) : undefined;
}

function mentions(value: JsonValue, field: string, found: Map<string, JsonObject[]>): Map<string, JsonObject[]> {
  if (Array.isArray(value)) for (const entry of value) mentions(entry, field, found);
  else if (isObject(value)) {
    const id = referenceOf(value, field);
    if (id !== undefined) found.set(id, [...found.get(id) ?? [], value]);
    for (const entry of Object.values(value)) mentions(entry, field, found);
  }
  return found;
}

function sharedFields([first, ...others]: readonly JsonObject[], field: string): readonly string[] {
  return first === undefined || others.length === 0 ? [] : Object.keys(first).filter((key) => key !== field && others.every((other) => same(other[key], first[key])));
}

function withReferences(view: JsonObject, field: string, name: string): JsonObject {
  const common = [...mentions(view, field, new Map())].map(([id, group]) => ({ id, first: group[0]!, keys: sharedFields(group, field) })).filter((entry) => entry.keys.length > 0);
  if (common.length === 0) return view;
  const moved = new Map(common.map((entry) => [entry.id, entry.keys]));
  const rebuilt = (value: JsonValue): JsonValue => {
    if (Array.isArray(value)) return value.map(rebuilt);
    if (!isObject(value)) return value;
    const id = referenceOf(value, field);
    const lifted = id === undefined ? [] : moved.get(id) ?? [];
    return Object.fromEntries(Object.entries(value).filter(([key]) => !lifted.includes(key)).map(([key, entry]) => [key, rebuilt(entry)]));
  };
  const stated = Object.fromEntries(common.map(({ id, first, keys }) => [id, Object.fromEntries(keys.map((key) => [key, rebuilt(first[key]!)]))]));
  return { ...Object.fromEntries(Object.entries(view).map(([key, entry]) => [key, rebuilt(entry)])), [name]: stated };
}

function withKeyedFields(view: JsonObject): JsonObject {
  const tables = new Map<string, Keyed>();
  const keyOf = (field: string, value: JsonValue): number => {
    const table: Keyed = tables.get(field) ?? new Map();
    tables.set(field, table);
    const identity = canonicalJson(value);
    const known = table.get(identity) ?? { key: table.size + 1, value };
    table.set(identity, known);
    return known.key;
  };
  const rebuilt = (value: JsonValue): JsonValue => {
    if (Array.isArray(value)) return value.map(rebuilt);
    if (!isObject(value)) return value;
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => {
      const shown = rebuilt(entry);
      return [key, Object.hasOwn(keyedFields, key) && (Array.isArray(shown) || isObject(shown)) ? keyOf(key, shown) : shown];
    }));
  };
  const shown = Object.fromEntries(Object.entries(view).map(([key, entry]) => [key, rebuilt(entry)]));
  return { ...shown, ...Object.fromEntries([...tables].map(([field, table]) => [keyedFields[field]!, Object.fromEntries([...table.values()].map((entry) => [String(entry.key), entry.value]))])) };
}

export function valueSourcesView(value: JsonValue, requiredOf: RequiredOf): JsonValue {
  if (!isObject(value) || value[sources.status] !== sourcesConfig.statuses.available) return value;
  const keyed = Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, key === KEYS.members ? membersByInput(objects(entry), requiredOf) : entry]));
  return withKeyedFields(Object.entries(references).reduce((view, [field, name]) => withReferences(view, field, name), keyed));
}
