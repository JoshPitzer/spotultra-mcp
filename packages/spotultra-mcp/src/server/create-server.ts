import { fromJsonSchema, McpServer } from "@modelcontextprotocol/server";
import { GatewayError, isObject, type Gateway, type GatewayRequest, type JsonObject } from "@spotultra/gateway-core";
import type { ApplicationConfiguration } from "../configuration/types.js";
import { renderPages } from "../instructions/pages.js";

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
  if (!isObject(properties) || !isObject(properties.topic) || !isObject(properties.topics)) throw new GatewayError("configuration_invalid", "The instructions tool schema must declare topic and topics properties.");
  properties.topic.enum = configuration.instructions.topics.map((page) => page.name);
  return schema;
}

function gatewaySchema(configuration: ApplicationConfiguration): JsonObject {
  const { tool, gateway_limits: limits } = configuration.settings;
  const stated = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(stated);
    if (!isObject(value)) return value;
    const keys = Object.keys(value);
    if (keys.length !== 1 || keys[0] !== tool.limit_reference) return Object.fromEntries(Object.entries(value).map(([key, member]) => [key, stated(member)]));
    const name = value[tool.limit_reference];
    const limit = typeof name === "string" && Object.hasOwn(limits, name) ? limits[name as keyof typeof limits] : undefined;
    if (typeof limit !== "number") throw new GatewayError("configuration_invalid", "The gateway tool schema names a limit that the gateway limits do not hold.");
    return limit;
  };
  return stated(configuration.tool_schema) as JsonObject;
}

export function createGatewayServer(configuration: ApplicationConfiguration, gateway: Gateway, services: ServerServices = {}): McpServer {
  const settings = configuration.settings;
  const server = new McpServer(configuration.identity, { instructions: services.instructions ?? settings.instructions });
  server.registerTool(settings.tool.name, {
    description: settings.tool.description,
    inputSchema: fromJsonSchema<GatewayRequest>(gatewaySchema(configuration)),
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
    inputSchema: fromJsonSchema<{ topic?: string; topics?: string[] }>(topicSchema(configuration)),
    annotations: pages.annotations,
  }, async (request) => {
    try {
      return { content: [{ type: "text", text: renderPages(configuration, [...new Set([...(request.topic === undefined ? [] : [request.topic]), ...(request.topics ?? [])])]) }] };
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
