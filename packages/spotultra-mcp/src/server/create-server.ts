import { fromJsonSchema, McpServer, type CallToolResult, type ContentBlock } from "@modelcontextprotocol/server";
import { contractsConfig, GatewayError, isObject, requestArguments, type Gateway, type GatewayRequest, type JsonObject } from "@spotultra/gateway-core";
import type { ApplicationConfiguration } from "../configuration/types.js";
import type { ExposedTool } from "../shared/exposed-tool.js";
import { search as required, serverConfig } from "./config.js";
import { errorResult } from "../presentation/error-result.js";
import { searchTool } from "./instructions.js";

const { format } = serverConfig;
const textType = contractsConfig.replies.text_type as "text";

export interface CallServices {
  prepared(signal: AbortSignal): Promise<void>;
  ended(): Promise<void>;
}

interface ServerServices {
  readonly instructions?: string;
  readonly dimensions_schema?: JsonObject;
  readonly exposed_tools?: readonly ExposedTool[];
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

function forwarder(gateway: Pick<Gateway, "execute">, call: CallServices | undefined): (request: GatewayRequest, signal: AbortSignal) => Promise<CallToolResult> {
  return async (request, signal) => {
    try {
      const { isError, content } = await gateway.execute(request, signal);
      if (isError || signal.aborted) await call?.ended();
      else await call?.prepared(signal);
      return { isError, content: content as ContentBlock[] };
    } catch (error) {
      await call?.ended();
      return { isError: true, content: [{ type: textType, text: JSON.stringify(errorResult(error)) }] };
    }
  };
}

export function createGatewayServer(configuration: ApplicationConfiguration, gateway: Gateway, services: ServerServices = {}): McpServer {
  const { dimensions_schema: dimensions, compactSearch } = services;
  if (dimensions === undefined) throw new GatewayError(required.search_schema_missing.code, required.search_schema_missing.message);
  if (compactSearch === undefined) throw new GatewayError(required.search_compaction_missing.code, required.search_compaction_missing.message);
  const settings = configuration.settings;
  const server = new McpServer(configuration.identity, { instructions: services.instructions ?? configuration.instructions });
  const forward = forwarder(gateway, services.call);
  server.registerTool(settings.tool.name, {
    description: settings.tool.description,
    inputSchema: fromJsonSchema<GatewayRequest>(structuredClone(configuration.tool_schema)),
    annotations: settings.tool.annotations,
  }, (request, context) => forward(request, context.mcpReq.signal));
  for (const tool of services.exposed_tools ?? []) {
    server.registerTool(tool.name, {
      description: tool.description,
      inputSchema: fromJsonSchema<JsonObject>(tool.input_schema),
      annotations: tool.annotations,
    }, (request, context) => forward({ ...tool.target, arguments: request }, context.mcpReq.signal));
  }
  const search = searchTool(configuration, gateway, compactSearch);
  server.registerTool(settings.tools.instructions.name, {
    description: settings.tools.instructions.description,
    inputSchema: fromJsonSchema<JsonObject>(searchInput(configuration, dimensions)),
    annotations: settings.tools.instructions.annotations,
  }, async (request, context) => {
    try {
      return { content: [{ type: textType, text: JSON.stringify(await search(request, context.mcpReq.signal)) }] };
    } catch (error) {
      return { isError: true, content: [{ type: textType, text: JSON.stringify(errorResult(error)) }] };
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
        return { content: [{ type: textType, text: JSON.stringify(await report(), null, format.indent) }] };
      } catch (error) {
        return { isError: true, content: [{ type: textType, text: JSON.stringify(errorResult(error)) }] };
      }
    });
  }
  return server;
}
