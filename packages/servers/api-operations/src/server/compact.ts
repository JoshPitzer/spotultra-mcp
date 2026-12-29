import { catalogConfig, isObject, type JsonObject } from "@spotultra/server-core";
import { serverConfig } from "./config.js";

const compactNames = serverConfig.result.compact;
const noteName = catalogConfig.replies.note;

interface Linked {
  readonly operation: unknown;
  readonly method: unknown;
  readonly path: unknown;
}

interface Shared {
  readonly names: Map<string, Linked>;
  readonly rows: Set<string>;
  readonly lists: Map<string, number>;
  readonly followers: Map<string, unknown>;
  readonly selectors: Map<string, unknown>;
  readonly notes: Map<string, unknown>;
  readonly retired: Map<string, unknown>;
  readonly byName: Map<string, unknown>;
}

type Fields = (entry: Record<string, unknown>) => Record<string, unknown>;

function linkOf(entry: unknown, shared: Shared): unknown {
  if (!isObject(entry) || typeof entry.id !== "string" || entry.operation === undefined) return entry;
  const { operation, method, path, ...link } = entry;
  const known = shared.names.get(entry.id);
  if (known === undefined || known.method === undefined) shared.names.set(entry.id, { operation, method, path });
  return link;
}

function pairOf(entry: unknown, shared: Shared): unknown {
  const link = linkOf(entry, shared);
  if (!isObject(link)) return link;
  const { id, input, for: target, ...rest } = link;
  if (Object.keys(rest).length > 0) return link;
  return target === undefined ? [id, input] : [id, input, target];
}

function replacementOf(entry: unknown, shared: Shared): unknown {
  if (!isObject(entry)) return entry;
  const { description: _description, ...replacement } = entry;
  const link = linkOf(replacement, shared);
  return isObject(link) && Object.keys(link).length === 1 && link.id !== undefined ? link.id : link;
}

function linksOf(links: unknown, shared: Shared, each: (entry: unknown, shared: Shared) => unknown = pairOf): unknown {
  return Array.isArray(links) ? links.map((entry) => each(entry, shared)) : links;
}

function defined(fields: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
}

function table(entries: unknown[], fields: Fields): unknown {
  if (entries.length === 0 || !entries.every(isObject)) return entries.map((entry) => isObject(entry) ? defined(fields(entry)) : entry);
  const values = entries.map((entry) => fields(entry));
  const columns = Object.keys(fields({})).filter((column, index) => index === 0 || values.some((row) => row[column] !== undefined && row[column] !== null));
  return { columns, rows: values.map((row) => columns.map((column) => row[column] ?? null)) };
}

function sharedList(list: unknown, shared: Shared): unknown {
  if (!Array.isArray(list)) return list;
  const key = JSON.stringify(list);
  const ref = shared.lists.get(key) ?? shared.lists.size + 1;
  shared.lists.set(key, ref);
  return ref;
}

function retiredOf(retired: unknown): unknown {
  return isObject(retired) ? retired.message : retired;
}

function itemFields(shared: Shared): Fields {
  return (item) => {
    const { id, operation, method, path } = item;
    if (id !== undefined) shared.rows.add(String(id));
    const followers = linksOf(item.produced_for, shared);
    if (followers !== undefined) shared.followers.set(String(id), followers);
    if (item.selector !== undefined) shared.selectors.set(String(id), item.selector);
    if (item[noteName] !== undefined) shared.notes.set(String(id), item[noteName]);
    if (item.retired !== undefined) shared.retired.set(String(id), retiredOf(item.retired));
    if (item.by_name !== undefined) shared.byName.set(String(id), item.by_name);
    return { [compactNames.id]: id, [compactNames.operation]: operation, [compactNames.method]: method, [compactNames.path]: path, [compactNames.sources]: sharedList(linksOf(item.sources, shared), shared) };
  };
}

function deprecatedFields(shared: Shared): Fields {
  return (entry) => {
    const { id, method, path, deprecated } = entry;
    return { [compactNames.id]: id, [compactNames.method]: method, [compactNames.path]: path, [compactNames.replaced_by]: isObject(deprecated) ? linksOf(deprecated.replaced_by, shared, replacementOf) : undefined };
  };
}

function deprecatedMatches(matches: unknown, shared: Shared): unknown {
  if (!isObject(matches) || !Array.isArray(matches.operations)) return matches;
  return { ...matches, operations: table(matches.operations, deprecatedFields(shared)) };
}

function lookup<T>(entries: Map<string, T>, view: (entries: Map<string, T>) => Record<string, unknown>): Record<string, unknown> | undefined {
  return entries.size === 0 ? undefined : view(entries);
}

function linkedOperation(linked: Linked): unknown {
  return linked.method === undefined || linked.path === undefined ? linked.operation : [linked.operation, linked.method, linked.path];
}

export function compactItems(reply: JsonObject): JsonObject {
  const { [compactNames.items]: found, [compactNames.deprecated_matches]: matches } = reply;
  if (!Array.isArray(found)) return reply;
  const shared: Shared = { names: new Map(), rows: new Set(), lists: new Map(), followers: new Map(), selectors: new Map(), notes: new Map(), retired: new Map(), byName: new Map() };
  const items = table(found, itemFields(shared));
  const deprecated_matches = matches === undefined ? undefined : deprecatedMatches(matches, shared);
  const source_lists = lookup(shared.lists, (lists) => Object.fromEntries([...lists].map(([key, ref]) => [ref, JSON.parse(key)])));
  const produced_for = lookup(shared.followers, Object.fromEntries);
  const selectors = lookup(shared.selectors, Object.fromEntries);
  const notes = lookup(shared.notes, Object.fromEntries);
  const retired = lookup(shared.retired, Object.fromEntries);
  const by_name = lookup(shared.byName, Object.fromEntries);
  const linked = new Map([...shared.names].filter(([id]) => !shared.rows.has(id)));
  const linked_operations = lookup(linked, (names) => Object.fromEntries([...names].map(([id, entry]) => [id, linkedOperation(entry)])));
  const { [compactNames.filters]: filters, [compactNames.offset]: offset, [compactNames.next_offset]: next, ...rest } = reply;
  const kept = {
    ...(isObject(filters) && Object.keys(filters).length === 0 ? {} : { [compactNames.filters]: filters }),
    ...(offset === 0 ? {} : { [compactNames.offset]: offset }),
    ...(next === null ? {} : { [compactNames.next_offset]: next }),
  };
  return { ...rest, ...defined(kept), ...defined({ [compactNames.items]: items, [compactNames.deprecated_matches]: deprecated_matches, [compactNames.source_lists]: source_lists, [compactNames.produced_for]: produced_for, [compactNames.selectors]: selectors, [compactNames.notes]: notes, [compactNames.retired]: retired, [compactNames.by_name]: by_name, [compactNames.linked_operations]: linked_operations }) } as JsonObject;
}
