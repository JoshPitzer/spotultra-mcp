import { fromJsonSchema, McpServer } from "@modelcontextprotocol/server";
import { GatewayError, isObject, type Gateway, type GatewayRequest, type JsonObject } from "@spotultra/gateway-core";
import type { ApplicationConfiguration } from "../configuration/types.js";
import { renderPage } from "../instructions/pages.js";

export interface ServerServices {
  readonly instructions?: string;
  readonly status?: () => Promise<JsonObject>;
}

export function errorResult(error: unknown): JsonObject {
  if (error instanceof GatewayError) {
    return { error: { code: error.code, message: error.message, ...(error.details ? { details: error.details } : {}) } };
  }
  return { error: { code: "gateway_unavailable", message: "The gateway could not complete the request." } };
}

function topicSchema(configuration: ApplicationConfiguration): JsonObject {
  const schema = structuredClone(configuration.settings.tools.instructions.input_schema);
  const properties = schema.properties;
  if (!isObject(properties) || !isObject(properties.topic)) throw new GatewayError("configuration_invalid", "The instructions tool schema must declare a topic property.");
  properties.topic.enum = configuration.instructions.topics.map((page) => page.name);
  return schema;
}

export function createGatewayServer(configuration: ApplicationConfiguration, gateway: Gateway, services: ServerServices = {}): McpServer {
  const settings = configuration.settings;
  const server = new McpServer(configuration.identity, { instructions: services.instructions ?? settings.instructions });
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
  const pages = settings.tools.instructions;
  server.registerTool(pages.name, {
    description: pages.description,
    inputSchema: fromJsonSchema<{ topic?: string }>(topicSchema(configuration)),
    annotations: pages.annotations,
  }, async (request) => {
    try {
      return { content: [{ type: "text", text: renderPage(configuration, request.topic) }] };
    } catch (error) {
      return { isError: true, content: [{ type: "text", text: JSON.stringify(errorResult(error)) }] };
    }
  });
  const report = services.status;
  if (report !== undefined) {
    server.registerTool(settings.tools.status.name, {
      description: settings.tools.status.description,
      inputSchema: fromJsonSchema<Record<string, never>>(settings.tools.status.input_schema),
      annotations: settings.tools.status.annotations,
    }, async () => {
      try {
        return { content: [{ type: "text", text: JSON.stringify(await report(), null, 2) }] };
      } catch (error) {
        return { isError: true, content: [{ type: "text", text: JSON.stringify(errorResult(error)) }] };
      }
    });
  }
  return server;
}
