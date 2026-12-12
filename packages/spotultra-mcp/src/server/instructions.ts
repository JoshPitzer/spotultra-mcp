import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { GatewayError, isObject, type Gateway, type JsonObject } from "@spotultra/gateway-core";
import type { ApplicationConfiguration } from "../configuration/types.js";

async function serverFolders(configuration: ApplicationConfiguration): Promise<Map<string, string>> {
  const settings = configuration.settings.instructions_files;
  const corpus = configuration.corpus_root;
  const bases = [
    ...Object.entries(settings.package).map(([publisher, path]) => [publisher, join(configuration.package_root, path)] as const),
    ...(corpus === undefined ? [] : Object.entries(settings.corpus).map(([publisher, path]) => [publisher, join(corpus, path)] as const)),
  ];
  const folders = new Map<string, string>();
  for (const [publisher, base] of bases) {
    const entries = await readdir(base, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) if (entry.isDirectory()) folders.set(publisher + settings.separator + entry.name, join(base, entry.name));
  }
  return folders;
}

export function serverInstructions(configuration: ApplicationConfiguration): (request: JsonObject) => Promise<JsonObject> {
  const settings = configuration.settings.instructions_files;
  const { arguments: names, reply, errors } = settings;
  const refuse = (error: { readonly code: string; readonly message: string }, details?: JsonObject): never => {
    throw new GatewayError(error.code, error.message, details);
  };
  return async (request) => {
    const folders = await serverFolders(configuration);
    const id = request[names.server_id];
    const root = typeof id === "string" ? folders.get(id) : undefined;
    if (root === undefined) return refuse(errors.server_unknown, { [reply.servers]: [...folders.keys()] });
    const read = async (...parts: string[]): Promise<string> => {
      try { return await readFile(join(root, ...parts), settings.encoding as BufferEncoding); } catch { return refuse(errors.instructions_unavailable); }
    };
    const server = { [reply.server_id]: id as string };
    const tool = request[names.tool];
    if (tool === undefined) return { ...server, [reply.instructions]: await read(settings.server_file + settings.extension) };
    let index: unknown;
    try { index = JSON.parse(await read(settings.index_file)); } catch (error) { if (error instanceof GatewayError) throw error; refuse(errors.instructions_unavailable); }
    if (!isObject(index)) return refuse(errors.instructions_unavailable);
    const listed = index as JsonObject;
    const known = typeof tool === "string" && Object.hasOwn(listed, tool) && Array.isArray(listed[tool]) ? (listed[tool] as unknown[]).map(String) : undefined;
    if (typeof tool !== "string" || known === undefined) return refuse(errors.tool_unknown, { [reply.tools]: Object.keys(listed) });
    const asked = request[names.parameter];
    if (!Array.isArray(asked)) return { ...server, [reply.tool]: tool, [reply.instructions]: await read(tool, settings.tool_file + settings.extension) };
    const wanted = asked.map(String);
    const found = wanted.filter((name) => known.includes(name));
    const missing = wanted.filter((name) => !known.includes(name));
    const texts = await Promise.all(found.map(async (name) => [name, await read(tool, name + settings.extension)] as const));
    return {
      ...server,
      [reply.tool]: tool,
      [reply.parameters]: Object.fromEntries(texts),
      ...(missing.length === 0 ? {} : { [reply.not_available]: missing, [reply.available]: known }),
    };
  };
}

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
  return { columns: Object.keys(fields({})), rows: entries.map((entry) => Object.values(fields(entry)).map((value) => value ?? null)) };
}

function sharedList(list: unknown, shared: Shared): unknown {
  if (!Array.isArray(list)) return list;
  const key = JSON.stringify(list);
  const ref = shared.lists.get(key) ?? shared.lists.size + 1;
  shared.lists.set(key, ref);
  return ref;
}

function itemFields(shared: Shared): Fields {
  return (item) => {
    const { id, operation, method, path } = item;
    if (id !== undefined) shared.rows.add(String(id));
    const followers = linksOf(item.produced_for, shared);
    if (followers !== undefined) shared.followers.set(String(id), followers);
    if (item.selector !== undefined) shared.selectors.set(String(id), item.selector);
    return { id, operation, method, path, sources: sharedList(linksOf(item.sources, shared), shared) };
  };
}

function deprecatedFields(shared: Shared): Fields {
  return (entry) => {
    const { id, method, path, deprecated } = entry;
    return { id, method, path, replaced_by: isObject(deprecated) ? linksOf(deprecated.replaced_by, shared, replacementOf) : undefined };
  };
}

function deprecatedMatches(matches: unknown, shared: Shared): unknown {
  if (!isObject(matches) || !Array.isArray(matches.operations)) return matches;
  return { ...matches, operations: table(matches.operations, deprecatedFields(shared)) };
}

function lookup<T>(entries: Map<string, T>, view: (entries: Map<string, T>) => Record<string, unknown>): Record<string, unknown> | undefined {
  return entries.size === 0 ? undefined : view(entries);
}

function linkedOperation(id: string, linked: Linked, rows: Set<string>): unknown {
  return rows.has(id) || linked.method === undefined || linked.path === undefined ? linked.operation : [linked.operation, linked.method, linked.path];
}

function compactItems(found: JsonObject): JsonObject {
  const { result } = found;
  if (!isObject(result) || !Array.isArray(result.items)) return found;
  const shared: Shared = { names: new Map(), rows: new Set(), lists: new Map(), followers: new Map(), selectors: new Map() };
  const items = table(result.items, itemFields(shared));
  const deprecated_matches = result.deprecated_matches === undefined ? undefined : deprecatedMatches(result.deprecated_matches, shared);
  const source_lists = lookup(shared.lists, (lists) => Object.fromEntries([...lists].map(([key, ref]) => [ref, JSON.parse(key)])));
  const produced_for = lookup(shared.followers, Object.fromEntries);
  const selectors = lookup(shared.selectors, Object.fromEntries);
  const linked_operations = lookup(shared.names, (names) => Object.fromEntries([...names].map(([id, linked]) => [id, linkedOperation(id, linked, shared.rows)])));
  return { ...found, result: { ...result, ...defined({ items, deprecated_matches, source_lists, produced_for, selectors, linked_operations }) } } as JsonObject;
}

export function searchTool(configuration: ApplicationConfiguration, gateway: Pick<Gateway, "operations" | "search">): (request: JsonObject, signal?: AbortSignal) => Promise<JsonObject> {
  const settings = configuration.settings.instructions_files;
  const { modes, arguments: names, reply, errors } = settings;
  const choices = Object.values(modes);
  const accepted = [names.mode, names.server_id, names.tool, names.parameter];
  const instructions = serverInstructions(configuration);
  return async (request, signal) => {
    const given = request[names.mode];
    const mode = typeof given === "string" ? choices.find((choice) => choice.toLowerCase() === given.toLowerCase()) : undefined;
    if (mode === undefined) throw new GatewayError(errors.mode_invalid.code, errors.mode_invalid.message, { [reply.field]: names.mode, [reply.modes]: choices });
    const { [names.mode]: _mode, ...fields } = request;
    if (mode === modes.operations) {
      const found = await gateway.operations(fields, signal);
      return fields[names.dimensions] !== undefined ? compactItems(found) : found;
    }
    const unknown = Object.keys(request).find((key) => !accepted.includes(key));
    if (unknown !== undefined) throw new GatewayError(errors.not_accepted.code, errors.not_accepted.message, { [reply.field]: unknown, [reply.accepted_fields]: accepted });
    if (Object.keys(fields).length === 0) return gateway.search({}, signal);
    return instructions(fields);
  };
}
