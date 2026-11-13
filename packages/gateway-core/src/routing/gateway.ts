import { page, searchServers, searchTools } from "../catalog/search.js";
import { resolveUpstream } from "../catalog/resolve.js";
import { assertActive, GatewayError } from "../contracts/errors.js";
import { jsonObject } from "../contracts/json.js";
import type { Gateway, GatewayLimits, JsonObject, UpstreamDefinition, UpstreamProvider } from "../contracts/types.js";
import { parseRequest } from "./requests.js";
import { admitTools, describeTool, toolDigest, validateArguments } from "./tools.js";

export interface GatewayInput {
  readonly definitions: readonly UpstreamDefinition[];
  readonly limits: GatewayLimits;
  readonly upstream: UpstreamProvider;
}

function validateLimits(limits: GatewayLimits): void {
  if (Object.values(limits).some((value) => !Number.isSafeInteger(value) || value <= 0) || limits.search_results > limits.max_page_size) {
    throw new GatewayError("configuration_invalid", "Gateway limits must be positive integers with a valid default page size.");
  }
}

export function createGateway(input: GatewayInput): Gateway {
  validateLimits(input.limits);
  const limits = Object.freeze({ ...input.limits });
  const definitions = structuredClone(input.definitions);
  if (new Set(definitions.map((entry) => entry.id)).size !== definitions.length) {
    throw new GatewayError("configuration_invalid", "Upstream identifiers must be unique.");
  }

  return {
    async execute(value: unknown, signal?: AbortSignal): Promise<JsonObject> {
      assertActive(signal);
      const request = parseRequest(value, limits);
      const finish = (reply: JsonObject): JsonObject => {
        assertActive(signal);
        return jsonObject(reply, limits.output_max_bytes, limits.json_max_depth, "result");
      };
      if (request.mode === "search" && request.server_id === undefined) {
        const items = searchServers(definitions, request.query, limits.summary_chars);
        return finish({ kind: "server_search", ...page(items, request.offset ?? 0, request.limit ?? limits.search_results) });
      }
      const target = resolveUpstream(definitions, request.server_id!, request.context);
      try {
        const tools = admitTools(await input.upstream.listTools(target, signal), limits);
        assertActive(signal);
        if (request.mode === "search") {
          const items = searchTools(tools, request.query, limits.summary_chars);
          return finish({ kind: "tool_search", server_id: target.definition.id, source: target.definition.source ?? "unknown", ...page(items, request.offset ?? 0, request.limit ?? limits.search_results) });
        }
        const tool = tools.find((entry) => entry.name === request.tool);
        if (!tool) throw new GatewayError("tool_not_found", "The selected tool is not present in the upstream's current catalog.");
        const digest = toolDigest(tool);
        if (request.mode === "describe") {
          return finish({ kind: "tool_description", server_id: target.definition.id, source: target.definition.source ?? "unknown", ...describeTool(tool), schema_sha256: digest });
        }
        if (request.schema_sha256 !== digest) {
          throw new GatewayError("schema_changed", "The tool definition changed or does not match. Describe it again before calling.");
        }
        validateArguments(tool, request.arguments!);
        assertActive(signal);
        let result: JsonObject;
        try {
          result = await input.upstream.callTool(target, tool.name, request.arguments!, signal, tool);
        } catch (error) {
          const details: JsonObject = {
            ...(error instanceof GatewayError ? error.details : undefined),
            automatic_retry: false,
            execution_outcome: "not_established",
          };
          if (error instanceof GatewayError) {
            throw new GatewayError(error.code, error.message, details);
          }
          if (signal?.aborted) {
            throw new GatewayError("request_cancelled", "The upstream call was interrupted; its execution outcome is not established.", details);
          }
          throw new GatewayError("upstream_unavailable", "The upstream call did not establish an execution outcome.", details);
        }
        try {
          return finish({ kind: "tool_result", server_id: target.definition.id, source: target.definition.source ?? "unknown", tool: tool.name, schema_sha256: digest, result });
        } catch (error) {
          if (error instanceof GatewayError) {
            throw new GatewayError(error.code, error.message, { ...error.details, upstream_call_completed: true });
          }
          throw error;
        }
      } catch (error) {
        if (error instanceof GatewayError) throw error;
        assertActive(signal);
        throw new GatewayError("upstream_unavailable", "The selected upstream could not complete this request.");
      }
    },
  };
}
