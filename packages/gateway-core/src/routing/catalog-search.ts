import { contractsConfig } from "../contracts/config.js";
import { assertActive, GatewayError } from "../contracts/errors.js";
import { isObject, jsonObject, parsed } from "../contracts/json.js";
import type { JsonObject, JsonValue, ResolvedUpstream, SearchToolDeclaration, UpstreamProvider, UpstreamTool } from "../contracts/types.js";
import { redacted } from "../privacy/redaction.js";
import { routingConfig } from "./config.js";
import { validateArguments } from "./argument-validation.js";

const shared = contractsConfig.errors.codes;
const names = routingConfig.requests.arguments;
const { catalog_search_kind: kind, read_only_annotation: readOnly, text_content_type: textType, codes, messages } = routingConfig.gateway;

interface CatalogSearchInput {
  readonly upstream: UpstreamProvider;
  readonly target: ResolvedUpstream;
  readonly tools: readonly UpstreamTool[];
  readonly declaration: SearchToolDeclaration;
  readonly dimensions?: JsonValue[];
  readonly limit?: number;
  readonly offset?: number;
  readonly filters: Readonly<Record<string, string>>;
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
    return jsonObject(part, undefined, input.max_depth, kind);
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
  const { dimensions_argument: dimensionsArgument, limit_argument: limitArgument, offset_argument: offsetArgument, filter_arguments: filterArguments = {} } = input.declaration;
  const unsupported = Object.keys(input.filters).find((field) => filterArguments[field] === undefined) ?? (input.offset !== undefined && offsetArgument === undefined ? names.offset : undefined);
  if (unsupported !== undefined) return fitted(input, failure(name, codes.operations_argument_unsupported, messages.operations_argument_unsupported, { field: unsupported }));
  const parameters: JsonObject = {
    ...(input.dimensions === undefined ? {} : { [dimensionsArgument]: input.dimensions }),
    ...Object.fromEntries(Object.entries(input.filters).map(([field, value]) => [filterArguments[field]!, value])),
    ...(input.offset === undefined ? {} : { [offsetArgument!]: input.offset }),
    ...(input.limit === undefined || limitArgument === undefined ? {} : { [limitArgument]: input.limit }),
  };
  try {
    validateArguments(tool, parameters);
  } catch (error) {
    const plain = refusal(name, error);
    return fitted(input, error instanceof GatewayError ? failure(name, error.code, error.message, error.details) : plain, plain);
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
    const error = fitted(input, failure(name, codes.catalog_search_failed, messages.catalog_search_failed, answer), failure(name, codes.catalog_search_failed, messages.catalog_search_failed));
    return redacted(error) as JsonObject;
  }
  return fitted(input, { tool: name, result: answer });
}
