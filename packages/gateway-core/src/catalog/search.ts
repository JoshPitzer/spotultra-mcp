import { contractsConfig } from "../contracts/config.js";
import type { JsonObject, UpstreamDefinition, UpstreamTool } from "../contracts/types.js";
import { catalogConfig } from "./config.js";

const { search } = catalogConfig;
const { sources } = contractsConfig.replies;
const TERM_SEPARATOR = new RegExp(search.term_separator.source, search.term_separator.flags);
const COMPACT_STRIP = new RegExp(search.compact_strip.source, search.compact_strip.flags);

export function queryTerms(query: string | undefined): string[] {
  return (query ?? "").normalize(search.normalization).toLowerCase().trim().split(TERM_SEPARATOR).filter(Boolean);
}

export function compact(text: string): string {
  return text.normalize(search.normalization).toLowerCase().replace(COMPACT_STRIP, "");
}

function rank(pattern: string | undefined, fields: readonly (string | undefined)[]): number | undefined {
  const wanted = compact(pattern ?? "");
  if (wanted.length === 0) return 0;
  const index = fields.findIndex((field) => field !== undefined && compact(field).includes(wanted));
  return index < 0 ? undefined : index;
}

function ranked<T>(items: readonly T[], score: (item: T) => number | undefined): T[] {
  return items
    .map((item, index) => ({ item, index, score: score(item) }))
    .filter((entry): entry is { item: T; index: number; score: number } => entry.score !== undefined)
    .sort((a, b) => a.score - b.score || a.index - b.index)
    .map((entry) => entry.item);
}

export function matchServers(definitions: readonly UpstreamDefinition[], pattern: string | undefined): UpstreamDefinition[] {
  return ranked(definitions, (server) => rank(pattern, [server.id, server.name]));
}

export function matchTools(tools: readonly UpstreamTool[], pattern: string | undefined): UpstreamTool[] {
  return ranked(tools, (tool) => rank(pattern, [tool.name, tool.title, tool.description]));
}

function summary(text: string, chars: number | undefined): JsonObject {
  return chars === undefined ? { description: text } : { description: text.slice(0, chars), description_truncated: text.length > chars };
}

export function serverEntry(server: UpstreamDefinition, chars: number | undefined): JsonObject {
  return {
    server_id: server.id,
    name: server.name,
    kind: server.kind,
    source: server.source ?? sources.unknown,
    ...summary(server.description, chars),
    required_context: [...server.context],
    requirements: [...server.requirements],
  };
}

export function toolSummary(tool: UpstreamTool, chars: number): JsonObject {
  return {
    tool: tool.name,
    ...(tool.title === undefined ? {} : { title: tool.title }),
    ...summary(tool.description ?? "", chars),
    ...(tool.annotations === undefined ? {} : { annotations: tool.annotations }),
  };
}
