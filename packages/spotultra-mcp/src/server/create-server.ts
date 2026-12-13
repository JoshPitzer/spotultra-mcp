import { fromJsonSchema, McpServer } from "@modelcontextprotocol/server";
import { contractsConfig, GatewayError, isObject, requestArguments, type Gateway, type GatewayRequest, type JsonObject } from "@spotultra/gateway-core";
import type { ApplicationConfiguration } from "../configuration/types.js";
import { search as required, serverConfig } from "./config.js";
import { errorResult } from "../presentation/error-result.js";
import { searchTool } from "./instructions.js";

const { format } = serverConfig;
const replyKinds = contractsConfig.replies.kinds;

export interface CallServices {
  prepared(signal: AbortSignal): Promise<void>;
  ended(): Promise<void>;
}

interface ServerServices {
  readonly instructions?: string;
  readonly dimensions_schema?: JsonObject;
  readonly compactSearch?: (reply: JsonObject) => JsonObject;
  readonly status?: () => Promise<JsonObject>;
  readonly call?: CallServices;
}

function searchInput(configuration: ApplicationConfiguration, dimensions: JsonObject): JsonObject {
  const schema = configuration.settings.tools.instructions.input_schema;
  const properties = isObject(schema.properties) ? schema.properties : {};
  const called = isObject(configuration.tool_schema.properties) ? configuration.tool_schema.properties : {};
  const context = [called[requestArguments.context], properties[requestArguments.context]].filter(isObject);
  return { ...schema, properties: { ...properties, [requestArguments.dimensions]: dimensions, [requestArguments.context]: Object.assign({}, ...context) } };
}

export function createGatewayServer(configuration: ApplicationConfiguration, gateway: Gateway, services: ServerServices = {}): McpServer {
  const { dimensions_schema: dimensions, compactSearch } = services;
  if (dimensions === undefined) throw new GatewayError(required.search_schema_missing.code, required.search_schema_missing.message);
  if (compactSearch === undefined) throw new GatewayError(required.search_compaction_missing.code, required.search_compaction_missing.message);
  const settings = configuration.settings;
  const server = new McpServer(configuration.identity, { instructions: services.instructions ?? configuration.instructions });
  server.registerTool(settings.tool.name, {
    description: settings.tool.description,
    inputSchema: fromJsonSchema<GatewayRequest>(structuredClone(configuration.tool_schema)),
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
  const search = searchTool(configuration, gateway, compactSearch);
  server.registerTool(settings.tools.instructions.name, {
    description: settings.tools.instructions.description,
    inputSchema: fromJsonSchema<JsonObject>(searchInput(configuration, dimensions)),
    annotations: settings.tools.instructions.annotations,
  }, async (request, context) => {
    try {
      return { content: [{ type: format.content_type as "text", text: JSON.stringify(await search(request, context.mcpReq.signal)) }] };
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
