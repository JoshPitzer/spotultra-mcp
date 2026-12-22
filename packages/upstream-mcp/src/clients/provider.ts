import { isInputRequiredResult, type Tool } from "@modelcontextprotocol/client";
import { contractsConfig, GatewayError, notStarted, type JsonObject, type UpstreamLimits, type UpstreamProvider, type UpstreamTool } from "@spotultra/gateway-core";
import { ConnectionPool } from "../lifecycle/pool.js";
import { httpConnections, type HttpTransportInput } from "../transports/streamable-http/connections.js";
import { withCallSignal } from "../transports/streamable-http/fetch.js";
import { clientsConfig } from "./config.js";
import { UpstreamClient } from "./results.js";

interface UpstreamProviderInput extends HttpTransportInput {
  readonly limits: UpstreamLimits;
  readonly identity: { readonly name: string; readonly version: string };
}

const shared = contractsConfig.errors.codes;
const { codes, messages } = clientsConfig.errors;

function objectCopy(value: unknown): JsonObject {
  const encoded = JSON.stringify(value, (_key, member: unknown) => {
    if (typeof member === "number" && !Number.isFinite(member)) {
      throw new GatewayError(codes.result_invalid, messages.non_finite_number);
    }
    return member;
  });
  if (encoded === undefined) throw new GatewayError(codes.result_invalid, messages.result_not_json);
  const copy: unknown = JSON.parse(encoded);
  if (copy === null || typeof copy !== "object" || Array.isArray(copy)) {
    throw new GatewayError(codes.result_invalid, messages.result_not_object);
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
  const pool = new ConnectionPool(input.limits, () => {
    const http = httpConnections(input);
    return {
      prepare(target) {
        const transport = http.prepare(target);
        return (lifetime) => ({ transport: transport(lifetime), client: new UpstreamClient(input.identity, { capabilities: {} }) });
      },
      close: http.close,
    };
  });
  return {
    async listTools(target, signal) {
      return pool.use(target, signal, async (client, operationSignal) => {
        const tools: UpstreamTool[] = [];
        const names = new Set<string>();
        const cursors = new Set<string>();
        let cursor: string | undefined;
        for (let page = 0; page < input.limits.max_catalog_pages; page += 1) {
          const result = await client.request({ method: clientsConfig.methods.list_tools as "tools/list", params: cursor === undefined ? {} : { cursor } }, {
            signal: operationSignal,
            timeout: input.limits.client_library_longest_timer_ms,
            maxTotalTimeout: input.limits.client_library_longest_timer_ms,
          });
          for (const tool of result.tools) {
            if (names.has(tool.name)) {
              throw new GatewayError(shared.upstream_catalog_invalid, messages.catalog_duplicate);
            }
            if (tools.length >= input.limits.max_tools) {
              throw new GatewayError(codes.catalog_too_large, messages.catalog_items);
            }
            names.add(tool.name);
            tools.push(descriptor(tool));
          }
          if (result.nextCursor === undefined) return Object.freeze(tools);
          if (cursors.has(result.nextCursor)) {
            throw new GatewayError(codes.catalog_cycle, messages.catalog_cycle);
          }
          cursors.add(result.nextCursor);
          cursor = result.nextCursor;
        }
        throw new GatewayError(codes.catalog_too_large, messages.catalog_pages);
      });
    },
    async serverInfo(target, signal) {
      return pool.use(target, signal, async (client) => {
        const info = client.getServerVersion();
        return info === undefined ? undefined : objectCopy(info);
      });
    },
    async serverInstructions(target, signal) {
      return pool.use(target, signal, async (client) => client.getInstructions());
    },
    async callTool(target, tool, arguments_, signal, toolDefinition) {
      let started = false;
      try {
        if (toolDefinition === undefined || toolDefinition.name !== tool) {
          throw new GatewayError(codes.tool_definition_required, messages.tool_definition_required);
        }
        return await pool.use(target, signal, async (client, operationSignal) => {
          started = true;
          const result = await withCallSignal(operationSignal, () => client.callTool({ name: tool, arguments: arguments_ }, {
            signal: operationSignal,
            timeout: input.limits.client_library_longest_timer_ms,
            maxTotalTimeout: input.limits.client_library_longest_timer_ms,
            toolDefinition: toolDefinition as Tool,
            allowInputRequired: true,
          }));
          if (isInputRequiredResult(result)) {
            throw new GatewayError(codes.interaction_required, messages.interaction_required);
          }
          return objectCopy(result);
        });
      } catch (error) {
        throw !started && error instanceof GatewayError ? notStarted(error) : error;
      }
    },
    close: () => pool.close(),
  };
}
