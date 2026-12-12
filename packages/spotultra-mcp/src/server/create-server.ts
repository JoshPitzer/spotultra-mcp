import { fromJsonSchema, McpServer } from "@modelcontextprotocol/server";
import { contractsConfig, isObject, type Gateway, type GatewayRequest, type JsonObject } from "@spotultra/gateway-core";
import type { ApplicationConfiguration } from "../configuration/types.js";
import { serverConfig } from "./config.js";
import { errorResult } from "../presentation/error-result.js";
import { searchTool } from "./instructions.js";
import { correctedSchema } from "@spotultra/server-api-operations";

const { format } = serverConfig;
const replyKinds = contractsConfig.replies.kinds;

export interface CallServices {
  prepared(signal: AbortSignal): Promise<void>;
  ended(): Promise<void>;
}

interface ServerServices {
  readonly instructions?: string;
  readonly status?: () => Promise<JsonObject>;
  readonly call?: CallServices;
}

export function createGatewayServer(configuration: ApplicationConfiguration, gateway: Gateway, services: ServerServices = {}): McpServer {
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
  const search = searchTool(configuration, gateway);
  const { arguments: names, modes } = settings.instructions_files;
  server.registerTool(settings.tools.instructions.name, {
    description: settings.tools.instructions.description,
    inputSchema: correctedSchema<JsonObject>(settings.tools.instructions.input_schema, names.query, (input) => input[names.mode] === modes.operations),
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
