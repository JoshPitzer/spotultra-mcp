import { contractsConfig } from "../contracts/config.js";
import type { JsonObject, JsonValue, UpstreamDefinition, UpstreamTool } from "../contracts/types.js";
import { catalogConfig } from "./config.js";

const { search } = catalogConfig;
const { sources } = contractsConfig.replies;
const TERM_SEPARATOR = new RegExp(search.term_separator.source, search.term_separator.flags);

export function queryTerms(query: string | undefined): string[] {
  return (query ?? "").normalize(search.normalization).toLowerCase().trim().split(TERM_SEPARATOR).filter(Boolean);
}

function summary(text: string, chars: number): JsonObject {
  return { description: text.slice(0, chars), description_truncated: text.length > chars };
}

export function page(items: readonly JsonValue[], offset: number, limit: number | undefined): JsonObject {
  const values = items.slice(offset, limit === undefined ? undefined : offset + limit);
  const next = offset + values.length;
  return { items: values, total: items.length, offset, ...(limit === undefined ? {} : { limit }), next_offset: next < items.length ? next : null };
}

export function searchServers(definitions: readonly UpstreamDefinition[], chars: number): JsonObject[] {
  return definitions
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

export function searchTools(tools: readonly UpstreamTool[], chars: number): JsonObject[] {
  return tools
    .map((tool) => ({
      tool: tool.name,
      ...(tool.title === undefined ? {} : { title: tool.title }),
      ...summary(tool.description ?? "", chars),
      ...(tool.annotations === undefined ? {} : { annotations: tool.annotations }),
    }));
}
