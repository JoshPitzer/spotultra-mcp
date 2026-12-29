import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { catalogSearchMembers, GatewayError, isObject, requestArguments, type Gateway, type JsonObject, type JsonValue } from "@spotultra/gateway-core";
import type { ApplicationConfiguration } from "../configuration/types.js";
import { liveInstructions } from "./live.js";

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

function serverInstructions(configuration: ApplicationConfiguration): (request: JsonObject) => Promise<JsonObject> {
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
    let index: unknown;
    try { index = JSON.parse(await read(settings.index_file)); } catch (error) { if (error instanceof GatewayError) throw error; refuse(errors.instructions_unavailable); }
    if (!isObject(index)) return refuse(errors.instructions_unavailable);
    const listed = index as JsonObject;
    const readTool = (name: string): Promise<string> => read(name, settings.tool_file + settings.extension);
    if (tool === undefined) {
      const [only, ...others] = Object.keys(listed);
      return {
        ...server, [reply.instructions]: await read(settings.server_file + settings.extension),
        ...(only === undefined || others.length ? {} : { [reply.tool]: only, [reply.tool_instructions]: await readTool(only) }),
      };
    }
    const known = typeof tool === "string" && Object.hasOwn(listed, tool) && Array.isArray(listed[tool]) ? (listed[tool] as unknown[]).map(String) : undefined;
    if (typeof tool !== "string" || known === undefined) return refuse(errors.tool_unknown, { [reply.tools]: Object.keys(listed) });
    const asked = request[names.parameter];
    if (!Array.isArray(asked)) return { ...server, [reply.tool]: tool, [reply.instructions]: await readTool(tool) };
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

export function searchTool(configuration: ApplicationConfiguration, gateway: Pick<Gateway, "operations" | "search" | "describe">, compact: (reply: JsonObject) => JsonObject): (request: JsonObject, signal?: AbortSignal) => Promise<JsonObject> {
  const settings = configuration.settings.instructions_files;
  const { modes, sources, arguments: names, reply, errors } = settings;
  const offline = [names.mode, names.source, names.server_id, names.tool, names.parameter];
  const instructions = serverInstructions(configuration);
  const live = liveInstructions(configuration, gateway);
  const choice = (given: JsonValue | undefined, field: string, choices: Readonly<Record<string, string>>, listed: string, error: { readonly code: string; readonly message: string }): string => {
    const values = Object.values(choices);
    const found = typeof given === "string" ? values.find((value) => value.toLowerCase() === given.toLowerCase()) : undefined;
    if (found === undefined) throw new GatewayError(error.code, error.message, { [reply.field]: field, [listed]: values });
    return found;
  };
  return async (request, signal) => {
    const mode = choice(request[names.mode], names.mode, modes, reply.modes, errors.mode_invalid);
    const { [names.mode]: _mode, ...fields } = request;
    if (mode === modes.operations) {
      const found = await gateway.operations(fields, signal);
      const result = found[catalogSearchMembers.result];
      return fields[requestArguments.dimensions] !== undefined && isObject(result) && Array.isArray(result.items) ? { ...found, [catalogSearchMembers.result]: compact(result) } : found;
    }
    const source = fields[names.source] === undefined ? sources.offline : choice(fields[names.source], names.source, sources, reply.sources, errors.source_invalid);
    const accepted = source === sources.live ? [...offline, names.context] : offline;
    const unknown = Object.keys(request).find((key) => !accepted.includes(key));
    if (unknown !== undefined) throw new GatewayError(errors.not_accepted.code, errors.not_accepted.message, { [reply.field]: unknown, [reply.accepted_fields]: accepted });
    const { [names.source]: _source, ...asked } = fields;
    if (source === sources.live) return live(asked, signal);
    if (Object.keys(asked).length === 0) return gateway.search({}, signal);
    return instructions(asked);
  };
}
