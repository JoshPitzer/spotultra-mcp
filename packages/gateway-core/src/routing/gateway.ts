import { page, queryTerms, searchServers, searchTools } from "../catalog/search.js";
import { resolveUpstream } from "../catalog/resolve.js";
import { contractsConfig } from "../contracts/config.js";
import { assertActive, GatewayError } from "../contracts/errors.js";
import { jsonObject } from "../contracts/json.js";
import type { DiagnosticStore, Gateway, GatewayLimits, JsonObject, UpstreamDefinition, UpstreamProvider, UpstreamTool } from "../contracts/types.js";
import { routingConfig } from "./config.js";
import { catalogSearch } from "./catalog-search.js";
import { diagnosticError, diagnosticReply } from "./diagnostics.js";
import { parseRequest } from "./requests.js";
import { withoutDuplicateText } from "./result.js";
import { validatedSpooled, type SpooledStrings } from "./spooled.js";
import { admitTools, describeTool, toolDigest, validateArguments } from "./tools.js";

const shared = contractsConfig.errors.codes;
const { kinds, sources, execution_outcomes: outcomes, hints } = contractsConfig.replies;
const { json_kind: jsonKind, catalog_search_member: catalogMember, call_refusals: refusals, codes, messages } = routingConfig.gateway;
const { modes } = routingConfig.requests;

export interface GatewayInput {
  readonly definitions: readonly UpstreamDefinition[];
  readonly limits: GatewayLimits;
  readonly upstream: UpstreamProvider;
  readonly spooled?: SpooledStrings;
  readonly diagnostics: DiagnosticStore;
}

function described(tool: UpstreamTool): JsonObject {
  return { ...describeTool(tool), schema_sha256: toolDigest(tool) };
}

function chosen(tools: readonly UpstreamTool[], name: string): UpstreamTool {
  const tool = tools.find((entry) => entry.name === name);
  if (!tool) throw new GatewayError(codes.tool_not_found, messages.tool_not_found, { tool: name });
  return tool;
}

function validateLimits(limits: GatewayLimits): void {
  if (Object.values(limits).some((value) => !Number.isSafeInteger(value) || value <= 0) || limits.search_results > limits.max_page_size || limits.server_search_results > limits.max_page_size) {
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
      return jsonObject(reply, undefined, limits.json_max_depth, jsonKind);
    };
    if (request.mode === modes.search && request.server_id === undefined) {
      const items = searchServers(definitions, request.query, limits.summary_chars);
      return finish({ kind: kinds.server_search, ...page(items, request.offset ?? 0, request.limit ?? limits.server_search_results), ...(items.length === 0 ? { hint: hints.server_search_empty } : {}) });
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
          const part = await catalogSearch({ upstream: input.upstream, target, tools, declaration, query: request.query, ...(request.limit === undefined ? {} : { limit: request.limit }), max_depth: limits.json_max_depth - 1, signal });
          return finish({ ...reply, [catalogMember]: part });
        }
        return finish(reply);
      }
      const origin = { server_id: target.definition.id, source: target.definition.source ?? sources.unknown };
      if (request.tools !== undefined) {
        return finish({ kind: kinds.tool_descriptions, ...origin, tools: request.tools.map((name) => described(chosen(tools, name))) });
      }
      const tool = chosen(tools, request.tool!);
      const digest = toolDigest(tool);
      if (request.mode === modes.describe) {
        return finish({ kind: kinds.tool_description, ...origin, ...described(tool) });
      }
      if (request.schema_sha256 !== digest) {
        return finish({ kind: kinds.tool_description, ...origin, ...described(tool), call_sent: false, reason: request.schema_sha256 === undefined ? refusals.schema_required : refusals.schema_changed, hint: hints.call_not_sent });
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
        const reply: JsonObject = { kind: kinds.tool_result, ...origin, tool: tool.name, schema_sha256: digest, result: withoutDuplicateText(result) };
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
