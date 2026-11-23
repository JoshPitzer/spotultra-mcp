import { fromJsonSchema, McpServer, type CallToolResult } from "@modelcontextprotocol/server";
import { ApiOperationsError, isObject, type InvocationContext, type JsonObject, type OperationCredentialSource } from "@spotultra/server-core";
import { operationsConfig } from "../operations/config.js";
import { outcomesConfig } from "../outcomes/config.js";
import type { Entry } from "../outcomes/store.js";
import { createCliRuntime, type CliRuntime } from "../runtime.js";
import { errors, refuse, stepError, type StepError } from "../shared/errors.js";
import { toolHandlers } from "../tools/index.js";
import { begin, status, type ToolWork } from "../work/steps.js";
import { serverConfig } from "./config.js";

const { identity, result, tools } = serverConfig;
const argumentNames: readonly string[] = Object.values(operationsConfig.arguments);
const unrecorded: readonly string[] = operationsConfig.unrecorded_arguments;

function toolResult(value: unknown, isError: boolean): CallToolResult {
  return { isError, content: [{ type: result.content_type as "text", text: JSON.stringify(value) }] };
}

interface ErrorReply {
  readonly error: StepError;
}

function errorResult(error: unknown): JsonObject {
  const known: StepError = error instanceof ApiOperationsError ? { code: error.code, message: error.message } : stepError(errors.unavailable);
  return { error: known } satisfies ErrorReply;
}

function argumentsOf(entry: Entry): JsonObject {
  return Object.fromEntries(Object.entries(entry.handle).filter(([key]) => argumentNames.includes(key)));
}

function schemaOf(schema: JsonObject): JsonObject {
  const properties = schema.properties;
  const hold = isObject(properties) ? properties[outcomesConfig.controls.hold_seconds] : undefined;
  if (!isObject(properties) || !isObject(hold)) return schema;
  return { ...schema, properties: { ...properties, [outcomesConfig.controls.hold_seconds]: { ...hold, ...outcomesConfig.hold_seconds } } };
}

function recorded(args: JsonObject): JsonObject {
  return Object.fromEntries(Object.entries(args).filter(([key]) => !unrecorded.includes(key)));
}

function handlerFor(runtime: CliRuntime): (key: string, request: JsonObject, signal: AbortSignal) => Promise<JsonObject> {
  const works = new Map<string, ToolWork>(Object.entries(toolHandlers));
  const keys = new Set(tools.map((tool) => tool.key));
  const started = tools.filter((tool) => tool.status_tool !== undefined);
  if (started.some((tool) => toolHandlers[tool.key] === undefined) || Object.keys(toolHandlers).some((key) => !keys.has(key))) refuse(errors.tools_unmatched);
  const reported = new Map<string, Set<string>>();
  for (const tool of started) {
    const set = reported.get(tool.status_tool!) ?? new Set<string>();
    set.add(tool.key);
    reported.set(tool.status_tool!, set);
  }
  if ([...reported.keys()].some((name) => !keys.has(name))) refuse(errors.tools_unmatched);
  return async (key, request, signal) => {
    const tool = tools.find((candidate) => candidate.key === key)!;
    const handlers = toolHandlers[key];
    if (handlers !== undefined) {
      handlers.check?.(request);
      return begin(runtime.environment, tool, request, handlers, recorded);
    }
    return status(runtime.environment, request, reported.get(key) ?? new Set(), works, argumentsOf, signal);
  };
}

export function createCliServer(runtime: CliRuntime): McpServer {
  const handle = handlerFor(runtime);
  const server = new McpServer({ name: identity.name, version: identity.version }, { instructions: identity.instructions });
  for (const tool of tools) {
    server.registerTool(tool.name, {
      description: tool.description,
      inputSchema: fromJsonSchema<JsonObject>(schemaOf(tool.input_schema as JsonObject)),
      annotations: tool.annotations,
    }, async (request, context) => {
      try {
        const reply = await handle(tool.key, request, context.mcpReq.signal);
        return toolResult(reply, isObject(reply.error));
      } catch (error) {
        return toolResult(errorResult(error), true);
      }
    });
  }
  return server;
}

export interface AuthoredServerStart {
  readonly corpus_root: string;
  readonly user_root?: string;
  readonly downloads_root?: string;
  readonly invocation: (signal?: AbortSignal) => Promise<InvocationContext>;
  readonly credentials: OperationCredentialSource;
}

export interface StartedAuthoredServer {
  createServer(): McpServer;
  close(): Promise<void>;
}

export const cliServer = Object.freeze({
  key: identity.key,
  takes: identity.takes,
  async start(input: AuthoredServerStart): Promise<StartedAuthoredServer> {
    const runtime = await createCliRuntime(input);
    return Object.freeze({ createServer: () => createCliServer(runtime), close: () => runtime.close() });
  },
  failure: (code: string, message: string): Error => new ApiOperationsError(code, message),
  reason: (error: unknown): { readonly code: string; readonly message: string } | undefined => error instanceof ApiOperationsError ? { code: error.code, message: error.message } : undefined,
});
