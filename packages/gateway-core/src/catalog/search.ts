import { contractsConfig } from "../contracts/config.js";
import type { JsonObject, JsonValue, UpstreamDefinition, UpstreamTool } from "../contracts/types.js";
import { catalogConfig } from "./config.js";

const { search } = catalogConfig;
const { sources } = contractsConfig.replies;
const TERM_SEPARATOR = new RegExp(search.term_separator.source, search.term_separator.flags);

export function queryTerms(query: string | undefined): string[] {
  return (query ?? "").normalize(search.normalization).toLowerCase().trim().split(TERM_SEPARATOR).filter(Boolean);
}

function matches(query: string | undefined, text: string): boolean {
  const terms = queryTerms(query);
  const haystack = text.normalize(search.normalization).toLowerCase();
  return terms.every((term) => haystack.includes(term));
}

function summary(text: string, chars: number): JsonObject {
  return { description: text.slice(0, chars), description_truncated: text.length > chars };
}

export function page(items: readonly JsonValue[], offset: number, limit: number): JsonObject {
  const values = items.slice(offset, offset + limit);
  const next = offset + values.length;
  return { items: values, total: items.length, offset, limit, next_offset: next < items.length ? next : null };
}

export function searchServers(definitions: readonly UpstreamDefinition[], query: string | undefined, chars: number): JsonObject[] {
  return definitions
    .filter((server) => matches(query, [server.id, server.name, server.description, ...server.keywords].join(search.text_joiner)))
    .map((server) => ({
      server_id: server.id,
      name: server.name,
      kind: server.kind,
      source: server.source ?? sources.unknown,
      ...summary(server.description, chars),
      required_context: [...server.context],
      requirements: [...server.requirements],
    }));
}

export function searchTools(tools: readonly UpstreamTool[], query: string | undefined, chars: number): JsonObject[] {
  return tools
    .filter((tool) => matches(query, [tool.name, tool.title ?? "", tool.description ?? ""].join(search.text_joiner)))
    .map((tool) => ({
      tool: tool.name,
      ...(tool.title === undefined ? {} : { title: tool.title }),
      ...summary(tool.description ?? "", chars),
      ...(tool.annotations === undefined ? {} : { annotations: tool.annotations }),
    }));
}
