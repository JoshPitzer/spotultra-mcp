import { fromJsonSchema, McpServer, type CallToolResult } from "@modelcontextprotocol/server";
import type { ApiOperationsRuntime } from "../runtime.js";
import { ApiOperationsError } from "../shared/errors.js";
import { isObject } from "../shared/json.js";
import type { JsonObject } from "../shared/json.js";
import { serverConfig } from "./config.js";
import { apiOperationsErrorResult } from "./errors.js";
import { operationHandlers, type ToolHandler } from "./operations.js";
import { advertisedSchema } from "./schemas.js";

const { errors, identity, result, tools } = serverConfig;

function toolResult(value: unknown, isError: boolean): CallToolResult {
  return { isError, content: [{ type: result.content_type as "text", text: JSON.stringify(value) }] };
}

function handlers(): ReadonlyMap<string, ToolHandler> {
  const configured = new Map(tools.map((tool) => [tool.key, operationHandlers[tool.key]]));
  if (configured.size !== tools.length || Object.keys(operationHandlers).some((key) => !configured.has(key))) {
    throw new ApiOperationsError(errors.tools_unmatched.code, errors.tools_unmatched.message);
  }
  const resolved = new Map<string, ToolHandler>();
  for (const [key, handler] of configured) {
    if (handler === undefined) throw new ApiOperationsError(errors.tools_unmatched.code, errors.tools_unmatched.message);
    resolved.set(key, handler);
  }
  return resolved;
}

export function createApiOperationsServer(runtime: ApiOperationsRuntime): McpServer {
  const dispatch = handlers();
  const server = new McpServer({ name: identity.name, version: identity.version }, { instructions: identity.instructions });
  for (const tool of tools) {
    const handler = dispatch.get(tool.key)!;
    server.registerTool(tool.name, {
      description: tool.description,
      inputSchema: fromJsonSchema<JsonObject>(advertisedSchema(tool.input_schema as JsonObject)),
      annotations: tool.annotations,
    }, async (request, context) => {
      try {
        const signal = context.mcpReq.signal;
        signal.throwIfAborted();
        const reply = await handler(runtime, request, signal);
        return toolResult(reply, isObject(reply.error));
      } catch (error) {
        return toolResult(apiOperationsErrorResult(error), true);
      }
    });
  }
  return server;
}
