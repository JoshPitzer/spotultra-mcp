import { fromJsonSchema, McpServer } from "@modelcontextprotocol/server";
import { GatewayError, isObject, type Gateway, type GatewayRequest, type JsonObject } from "@spotultra/gateway-core";
import type { ApplicationConfiguration } from "../configuration/types.js";

export function errorResult(error: unknown): JsonObject {
  if (error instanceof GatewayError) {
    return { error: { code: error.code, message: error.message, ...(error.details ? { details: error.details } : {}) } };
  }
  return { error: { code: "gateway_unavailable", message: "The gateway could not complete the request." } };
}

export function createGatewayServer(configuration: ApplicationConfiguration, gateway: Gateway, instructions = configuration.settings.instructions): McpServer {
  const settings = configuration.settings;
  const server = new McpServer(configuration.identity, { instructions });
  server.registerTool(settings.tool.name, {
    description: settings.tool.description,
    inputSchema: fromJsonSchema<GatewayRequest>(configuration.tool_schema),
    annotations: settings.tool.annotations,
  }, async (request, context) => {
    try {
      const reply = await gateway.execute(request, context.mcpReq.signal);
      const upstreamError = reply.kind === "tool_result" && isObject(reply.result) && reply.result.isError === true;
      return { isError: upstreamError, content: [{ type: "text", text: JSON.stringify(reply) }] };
    } catch (error) {
      return { isError: true, content: [{ type: "text", text: JSON.stringify(errorResult(error)) }] };
    }
  });
  return server;
}
