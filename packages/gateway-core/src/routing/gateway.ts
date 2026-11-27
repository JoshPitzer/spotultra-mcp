import { page, queryTerms, searchServers, searchTools } from "../catalog/search.js";
import { resolveUpstream } from "../catalog/resolve.js";
import { contractsConfig } from "../contracts/config.js";
import { assertActive, GatewayError } from "../contracts/errors.js";
import { jsonObject } from "../contracts/json.js";
import type { DiagnosticStore, Gateway, GatewayLimits, JsonObject, UpstreamDefinition, UpstreamProvider } from "../contracts/types.js";
import { routingConfig } from "./config.js";
import { catalogSearch } from "./catalog-search.js";
import { diagnosticError, diagnosticReply } from "./diagnostics.js";
import { parseRequest } from "./requests.js";
import { withoutDuplicateText } from "./result.js";
import { validatedSpooled, type SpooledStrings } from "./spooled.js";
import { admitTools, describeTool, toolDigest, validateArguments } from "./tools.js";

const shared = contractsConfig.errors.codes;
const { kinds, sources, execution_outcomes: outcomes } = contractsConfig.replies;
const { canonical } = contractsConfig.json;
const encoding = contractsConfig.json.encoding as BufferEncoding;
const { json_kind: jsonKind, catalog_search_member: catalogMember, codes, messages } = routingConfig.gateway;
const { modes } = routingConfig.requests;

export interface GatewayInput {
  readonly definitions: readonly UpstreamDefinition[];
  readonly limits: GatewayLimits;
  readonly upstream: UpstreamProvider;
  readonly spooled?: SpooledStrings;
  readonly diagnostics: DiagnosticStore;
}

function validateLimits(limits: GatewayLimits): void {
  if (Object.values(limits).some((value) => !Number.isSafeInteger(value) || value <= 0) || limits.search_results > limits.max_page_size) {
    throw new GatewayError(codes.configuration_invalid, messages.limits_invalid);
  }
}

export function createGateway(input: GatewayInput): Gateway {
  validateLimits(input.limits);
  const limits = Object.freeze({ ...input.limits });
  const definitions = structuredClone(input.definitions);
  if (new Set(definitions.map((entry) => entry.id)).size !== definitions.length) {
    throw new GatewayError(codes.configuration_invalid, messages.identifiers_duplicate);
  }

  async function run(value: unknown, signal?: AbortSignal): Promise<JsonObject> {
    assertActive(signal);
    const request = parseRequest(value, limits);
    const finish = (reply: JsonObject): JsonObject => {
      assertActive(signal);
      return jsonObject(reply, limits.output_max_bytes, limits.json_max_depth, jsonKind);
    };
    if (request.mode === modes.search && request.server_id === undefined) {
      const items = searchServers(definitions, request.query, limits.summary_chars);
      return finish({ kind: kinds.server_search, ...page(items, request.offset ?? 0, request.limit ?? limits.search_results) });
    }
    const target = resolveUpstream(definitions, request.server_id!, request.context);
    try {
      const tools = admitTools(await input.upstream.listTools(target, signal), limits);
      assertActive(signal);
      if (request.mode === modes.search) {
        const items = searchTools(tools, request.query, limits.summary_chars);
        const reply: JsonObject = { kind: kinds.tool_search, server_id: target.definition.id, source: target.definition.source ?? sources.unknown, ...page(items, request.offset ?? 0, request.limit ?? limits.search_results) };
        const declaration = target.definition.search_tool;
        if (request.query !== undefined && queryTerms(request.query).length > 0 && (request.offset ?? 0) === 0 && declaration !== undefined) {
          const overhead = JSON.stringify(catalogMember) + canonical.key_separator + canonical.item_separator;
          const budget = limits.output_max_bytes - Buffer.byteLength(JSON.stringify(reply), encoding) - Buffer.byteLength(overhead, encoding);
          const part = await catalogSearch({ upstream: input.upstream, target, tools, declaration, query: request.query, max_bytes: budget, max_depth: limits.json_max_depth - 1, signal });
          return finish({ ...reply, [catalogMember]: part });
        }
        return finish(reply);
      }
      const tool = tools.find((entry) => entry.name === request.tool);
      if (!tool) throw new GatewayError(codes.tool_not_found, messages.tool_not_found);
      const digest = toolDigest(tool);
      if (request.mode === modes.describe) {
        return finish({ kind: kinds.tool_description, server_id: target.definition.id, source: target.definition.source ?? sources.unknown, ...describeTool(tool), schema_sha256: digest });
      }
      if (request.schema_sha256 !== digest) {
        throw new GatewayError(codes.schema_changed, messages.schema_changed);
      }
      if (!validatedSpooled(tool, request.arguments!, input.spooled)) validateArguments(tool, request.arguments!);
      assertActive(signal);
      let result: JsonObject;
      try {
        result = await input.upstream.callTool(target, tool.name, request.arguments!, signal, tool);
      } catch (error) {
        const details: JsonObject = {
          ...(error instanceof GatewayError ? error.details : undefined),
          automatic_retry: false,
          execution_outcome: outcomes.not_established,
        };
        if (error instanceof GatewayError) {
          throw new GatewayError(error.code, error.message, details);
        }
        if (signal?.aborted) {
          throw new GatewayError(shared.request_cancelled, messages.call_interrupted, details);
        }
        throw new GatewayError(shared.upstream_unavailable, messages.call_unestablished, details);
      }
      try {
        const reply: JsonObject = { kind: kinds.tool_result, server_id: target.definition.id, source: target.definition.source ?? sources.unknown, tool: tool.name, schema_sha256: digest, result: withoutDuplicateText(result) };
        return finish(result.isError === true ? await diagnosticReply(reply, limits, input.diagnostics) : reply);
      } catch (error) {
        if (error instanceof GatewayError) {
          throw new GatewayError(error.code, error.message, { ...error.details, upstream_call_completed: true });
        }
        throw error;
      }
    } catch (error) {
      if (error instanceof GatewayError) throw error;
      assertActive(signal);
      throw new GatewayError(shared.upstream_unavailable, messages.upstream_failed);
    }
  }

  return {
    async execute(value: unknown, signal?: AbortSignal): Promise<JsonObject> {
      try {
        return await run(value, signal);
      } catch (error) {
        if (error instanceof GatewayError) throw await diagnosticError(error, limits, input.diagnostics);
        throw error;
      }
    },
  };
}
