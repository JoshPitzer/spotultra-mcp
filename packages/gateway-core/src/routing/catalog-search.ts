import { contractsConfig } from "../contracts/config.js";
import { assertActive, GatewayError } from "../contracts/errors.js";
import { isObject, jsonObject } from "../contracts/json.js";
import type { JsonObject, JsonValue, ResolvedUpstream, SearchToolDeclaration, UpstreamProvider, UpstreamTool } from "../contracts/types.js";
import { routingConfig } from "./config.js";
import { validateArguments } from "./tools.js";

const shared = contractsConfig.errors.codes;
const { catalog_search_kind: kind, read_only_annotation: readOnly, text_content_type: textType, codes, messages } = routingConfig.gateway;

export interface CatalogSearchInput {
  readonly upstream: UpstreamProvider;
  readonly target: ResolvedUpstream;
  readonly tools: readonly UpstreamTool[];
  readonly declaration: SearchToolDeclaration;
  readonly query: string;
  readonly max_bytes: number;
  readonly max_depth: number;
  readonly signal: AbortSignal | undefined;
}

function failure(tool: string, code: string, message: string, details?: JsonValue): JsonObject {
  return { tool, error: { code, message, automatic_retry: false, ...(details === undefined ? {} : { details }) } };
}

function refusal(tool: string, error: unknown): JsonObject {
  return error instanceof GatewayError
    ? failure(tool, error.code, error.message)
    : failure(tool, shared.upstream_unavailable, messages.call_unestablished);
}

function parsed(text: string): JsonValue | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return value !== null && typeof value === "object" ? value as JsonValue : undefined;
  } catch {
    return undefined;
  }
}

function embedded(result: JsonObject): JsonValue {
  if (isObject(result.structuredContent)) return result.structuredContent as JsonObject;
  const content = result.content;
  if (Array.isArray(content) && content.length === 1) {
    const item = content[0];
    if (isObject(item) && item.type === textType && typeof item.text === "string") return parsed(item.text) ?? item.text;
  }
  return result;
}

function fitted(input: CatalogSearchInput, part: JsonObject, withoutDetails?: JsonObject): JsonObject {
  try {
    return jsonObject(part, input.max_bytes, input.max_depth, kind);
  } catch (error) {
    return withoutDetails ?? refusal(input.declaration.name, error);
  }
}

export async function catalogSearch(input: CatalogSearchInput): Promise<JsonObject> {
  const name = input.declaration.name;
  const tool = input.tools.find((entry) => entry.name === name);
  if (tool === undefined || tool.annotations?.[readOnly] !== true) {
    return fitted(input, failure(name, codes.catalog_search_refused, messages.catalog_search_refused));
  }
  const parameters: JsonObject = { [input.declaration.query_argument]: input.query };
  try {
    validateArguments(tool, parameters);
  } catch (error) {
    return fitted(input, refusal(name, error));
  }
  let result: JsonObject;
  try {
    result = await input.upstream.callTool(input.target, tool.name, parameters, input.signal, tool);
  } catch (error) {
    assertActive(input.signal);
    return fitted(input, refusal(name, error));
  }
  const answer = embedded(result);
  if (result.isError === true) {
    return fitted(input, failure(name, codes.catalog_search_failed, messages.catalog_search_failed, answer), failure(name, codes.catalog_search_failed, messages.catalog_search_failed));
  }
  return fitted(input, { tool: name, result: answer });
}
