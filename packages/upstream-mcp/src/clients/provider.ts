import { isInputRequiredResult, type Tool } from "@modelcontextprotocol/client";
import { GatewayError, type JsonObject, type UpstreamProvider, type UpstreamTool } from "@spotultra/gateway-core";
import { ConnectionPool, type UpstreamProviderInput } from "../lifecycle/pool.js";

function objectCopy(value: unknown): JsonObject {
  const encoded = JSON.stringify(value, (_key, member: unknown) => {
    if (typeof member === "number" && !Number.isFinite(member)) {
      throw new GatewayError("upstream_result_invalid", "The upstream result contains a non-finite number.");
    }
    return member;
  });
  if (encoded === undefined) throw new GatewayError("upstream_result_invalid", "The upstream returned an invalid JSON result.");
  const copy: unknown = JSON.parse(encoded);
  if (copy === null || typeof copy !== "object" || Array.isArray(copy)) {
    throw new GatewayError("upstream_result_invalid", "The upstream returned a non-object result.");
  }
  return copy as JsonObject;
}

function descriptor(tool: Tool): UpstreamTool {
  return {
    name: tool.name,
    ...(tool.title === undefined ? {} : { title: tool.title }),
    ...(tool.description === undefined ? {} : { description: tool.description }),
    inputSchema: objectCopy(tool.inputSchema),
    ...(tool.outputSchema === undefined ? {} : { outputSchema: objectCopy(tool.outputSchema) }),
    ...(tool.annotations === undefined ? {} : { annotations: objectCopy(tool.annotations) }),
  };
}

export function createUpstreamProvider(input: UpstreamProviderInput): UpstreamProvider {
  const pool = new ConnectionPool(input);
  return {
    async listTools(target, signal) {
      return pool.use(target, signal, async (client, operationSignal) => {
        const tools: UpstreamTool[] = [];
        const names = new Set<string>();
        const cursors = new Set<string>();
        let cursor: string | undefined;
        for (let page = 0; page < input.limits.max_catalog_pages; page += 1) {
          const result = await client.request({ method: "tools/list", params: cursor === undefined ? {} : { cursor } }, {
            signal: operationSignal,
            timeout: input.limits.client_library_longest_timer_ms,
            maxTotalTimeout: input.limits.client_library_longest_timer_ms,
          });
          for (const tool of result.tools) {
            if (names.has(tool.name)) {
              throw new GatewayError("upstream_catalog_invalid", "The upstream tool catalog contains duplicate tool names.");
            }
            if (tools.length >= input.limits.max_tools) {
              throw new GatewayError("upstream_catalog_too_large", "The upstream tool catalog exceeded its configured item limit.");
            }
            names.add(tool.name);
            tools.push(descriptor(tool));
          }
          if (result.nextCursor === undefined) return Object.freeze(tools);
          if (cursors.has(result.nextCursor)) {
            throw new GatewayError("upstream_catalog_cycle", "The upstream tool catalog repeated a pagination cursor.");
          }
          cursors.add(result.nextCursor);
          cursor = result.nextCursor;
        }
        throw new GatewayError("upstream_catalog_too_large", "The upstream tool catalog exceeded its configured page limit.");
      });
    },
    async callTool(target, tool, arguments_, signal, toolDefinition) {
      if (toolDefinition === undefined || toolDefinition.name !== tool) {
        throw new GatewayError("upstream_tool_definition_required", "A freshly described tool definition is required before calling an upstream tool.");
      }
      return pool.use(target, signal, async (client, operationSignal) => {
        const result = await client.callTool({ name: tool, arguments: arguments_ }, {
          signal: operationSignal,
          timeout: input.limits.client_library_longest_timer_ms,
          maxTotalTimeout: input.limits.client_library_longest_timer_ms,
          toolDefinition: toolDefinition as Tool,
          allowInputRequired: true,
        });
        if (isInputRequiredResult(result)) {
          throw new GatewayError("upstream_interaction_required", "The upstream tool requires an additional interaction that this gateway pass does not support. The tool call was not replayed.");
        }
        return objectCopy(result);
      });
    },
    close: () => pool.close(),
  };
}
