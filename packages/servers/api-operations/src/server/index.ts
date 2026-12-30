import { fromJsonSchema, McpServer } from "@modelcontextprotocol/server";
import { createApiOperationsRuntime, type ApiOperationsRuntime, type ApiOperationsRuntimeInput } from "../runtime.js";
import { ApiOperationsError, isObject, toolResult, type InvocationContext, type JsonObject, type OperationCredentialSource, type SpoolRegistry } from "@spotultra/server-core";
import { runsConfig } from "../runs/config.js";
import { serverConfig } from "./config.js";
import { apiOperationsErrorResult } from "./errors.js";
import { operationHandlers, type ToolHandler } from "./operations.js";
import { withOperationIds } from "./references.js";
import { advertisedSchema } from "./schemas.js";
import { compactItems } from "./compact.js";
import { runRequestMembers } from "../protocol/runs.js";

const { errors, identity, result, tools } = serverConfig;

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
        const reply = await handler(runtime, withOperationIds(runtime, request), signal);
        return toolResult(reply, isObject(reply[runsConfig.members.sections.error]) && reply[runRequestMembers.run_id] === undefined, result.content_type as "text");
      } catch (error) {
        return toolResult(apiOperationsErrorResult(error), true, result.content_type as "text");
      }
    });
  }
  return server;
}

interface AuthoredServerStart {
  readonly corpus_root: string;
  readonly user_root?: string;
  readonly uncertain_root?: string;
  readonly downloads_root?: string;
  readonly files_root?: string;
  readonly spool_root?: string;
  readonly spool_registry?: SpoolRegistry;
  readonly runs_root?: string;
  readonly invocation: (signal?: AbortSignal) => Promise<InvocationContext>;
  readonly credentials: OperationCredentialSource;
  readonly wait_limit?: ApiOperationsRuntimeInput["wait_limit"];
}

interface StartedAuthoredServer {
  createServer(): McpServer;
  close(): Promise<void>;
}

const catalogTool = tools.find((tool) => tool.catalog_search !== undefined);

export const apiOperationsServer = Object.freeze({
  key: identity.key,
  takes: identity.takes,
  ...(catalogTool?.catalog_search === undefined ? {} : {
    search_tool: { name: catalogTool.name, ...catalogTool.catalog_search },
    searchSchema: (): JsonObject => advertisedSchema(catalogTool.input_schema as JsonObject),
    compactSearch: compactItems,
  }),
  spooled: Object.freeze(Object.fromEntries(tools.flatMap((tool) => tool.spooled_member === undefined ? [] : [[tool.name, tool.spooled_member]]))),
  async start(input: AuthoredServerStart): Promise<StartedAuthoredServer> {
    const { downloads_root: downloads, ...rest } = input;
    if (downloads === undefined) throw new ApiOperationsError(errors.roots_missing.code, errors.roots_missing.message);
    const runtime = await createApiOperationsRuntime({ ...rest, downloads_root: downloads });
    return Object.freeze({ createServer: () => createApiOperationsServer(runtime), close: () => runtime.close() });
  },
  failure: (code: string, message: string): Error => new ApiOperationsError(code, message),
  reason: (error: unknown): { readonly code: string; readonly message: string } | undefined => error instanceof ApiOperationsError ? { code: error.code, message: error.message } : undefined,
});
