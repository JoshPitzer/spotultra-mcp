import { fromJsonSchema, McpServer } from "@modelcontextprotocol/server";
import { contractsConfig, GatewayError, isObject, type Gateway, type GatewayRequest, type JsonObject } from "@spotultra/gateway-core";
import type { ApplicationConfiguration } from "../configuration/types.js";
import { renderPages } from "../instructions/pages.js";
import { serverConfig } from "./config.js";
import { cliDetails, cliDiscoveryTopic, type RegisteredCli } from "../data/cli-discovery.js";

const { errors, format } = serverConfig;
const replyKinds = contractsConfig.replies.kinds;

export interface CallServices {
  prepared(signal: AbortSignal): Promise<void>;
  ended(): Promise<void>;
}

export interface ServerServices {
  readonly instructions?: string;
  readonly registeredCli?: RegisteredCli;
  readonly status?: () => Promise<JsonObject>;
  readonly call?: CallServices;
}

export function errorResult(error: unknown): JsonObject {
  if (error instanceof GatewayError) {
    return { error: { code: error.code, message: error.message, ...(error.details ? { details: error.details } : {}) } };
  }
  return { error: { code: errors.unavailable.code, message: errors.unavailable.message } };
}

function topicSchema(configuration: ApplicationConfiguration): JsonObject {
  const schema = structuredClone(configuration.settings.tools.instructions.input_schema);
  const properties = schema.properties;
  const names = configuration.settings.tools.instructions.arguments;
  const topic = isObject(properties) ? properties[names.topic] : undefined;
  if (!isObject(properties) || !isObject(topic) || !isObject(properties[names.topics])) throw new GatewayError(errors.instructions_schema.code, errors.instructions_schema.message);
  topic.enum = configuration.instructions.topics.map((page) => page.name);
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
    if (typeof limit !== "number") throw new GatewayError(errors.limit_unknown.code, errors.limit_unknown.message);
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
      const upstreamError = reply.kind === replyKinds.tool_result && isObject(reply.result) && reply.result.isError === true;
      const text = JSON.stringify(reply);
      if (upstreamError || context.mcpReq.signal.aborted) await services.call?.ended();
      else await services.call?.prepared(context.mcpReq.signal);
      return { isError: upstreamError, content: [{ type: format.content_type as "text", text }] };
    } catch (error) {
      await services.call?.ended();
      return { isError: true, content: [{ type: format.content_type as "text", text: JSON.stringify(errorResult(error)) }] };
    }
  });
  const pages = settings.tools.instructions;
  server.registerTool(pages.name, {
    description: pages.description,
    inputSchema: fromJsonSchema<{ topic?: string; topics?: string[] }>(topicSchema(configuration)),
    annotations: pages.annotations,
  }, async (request) => {
    try {
      const topic = request[pages.arguments.topic as "topic"];
      const topics = request[pages.arguments.topics as "topics"];
      const selected = [...new Set([...(topic === undefined ? [] : [topic]), ...(topics ?? [])])];
      const detail = services.registeredCli !== undefined && selected.includes(cliDiscoveryTopic)
        ? { topic: cliDiscoveryTopic, text: cliDetails(services.registeredCli) } : undefined;
      return { content: [{ type: format.content_type as "text", text: renderPages(configuration, selected, detail) }] };
    } catch (error) {
      return { isError: true, content: [{ type: format.content_type as "text", text: JSON.stringify(errorResult(error)) }] };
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
        return { content: [{ type: format.content_type as "text", text: JSON.stringify(await report(), null, format.indent) }] };
      } catch (error) {
        return { isError: true, content: [{ type: format.content_type as "text", text: JSON.stringify(errorResult(error)) }] };
      }
    });
  }
  return server;
}
