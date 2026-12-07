import { fromJsonSchema, McpServer, type CallToolResult } from "@modelcontextprotocol/server";
import { ApiOperationsError, interleave, isObject, type InvocationContext, type JsonObject, type OperationCredentialSource } from "@spotultra/server-core";
import { layoutConfig } from "../layout/config.js";
import { operationsConfig } from "../operations/config.js";
import { workConfig } from "../work/config.js";
import type { Entry } from "../outcomes/store.js";
import { createCliRuntime, type CliRuntime } from "../runtime.js";
import { errors, refuse, stepError, type StepError } from "../shared/errors.js";
import { toolHandlers } from "../tools/index.js";
import { begin, status, type ToolWork } from "../work/steps.js";
import { serverConfig } from "./config.js";

const { identity, result, tools } = serverConfig;
const argumentNames: readonly string[] = Object.values(operationsConfig.arguments);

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

function guidance(text: string): string {
  const { query_folder_marker: folderMarker, query_file_marker: fileMarker, wait_marker: waitMarker } = serverConfig.workSchema;
  const limits = layoutConfig.query_location_limits;
  return text.replaceAll(waitMarker, String(workConfig.wait_seconds)).replaceAll(folderMarker, String(limits.folder_characters)).replaceAll(fileMarker, String(limits.file_characters));
}

function schemaOf(schema: JsonObject): JsonObject {
  if (!isObject(schema.properties)) return schema;
  const properties = { ...schema.properties };
  const controls = workConfig.controls;
  if (isObject(properties[controls.step])) {
    const step = serverConfig.workSchema.step;
    properties[controls.step] = { type: step.type, minimum: workConfig.default_step, maximum: step.maximum, description: interleave(step.description, [String(workConfig.default_step)]) };
  }
  const hold = properties[controls.hold_seconds];
  if (isObject(hold)) properties[controls.hold_seconds] = { ...hold, ...workConfig.hold_seconds };
  return { ...schema, properties };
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
      return begin(runtime.environment, tool, request, handlers, (args) => args);
    }
    return status(runtime.environment, request, reported.get(key) ?? new Set(), works, argumentsOf, signal);
  };
}

export function createCliServer(runtime: CliRuntime): McpServer {
  const handle = handlerFor(runtime);
  const server = new McpServer({ name: identity.name, version: identity.version }, { instructions: guidance(identity.instructions) });
  for (const tool of tools) {
    server.registerTool(tool.name, {
      description: guidance(tool.description),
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
  readonly uncertain_root?: string;
  readonly downloads_root?: string;
  readonly catalog_root?: string;
  readonly invocation: (signal?: AbortSignal) => Promise<InvocationContext>;
  readonly credentials: OperationCredentialSource;
  readonly redact: (value: JsonObject) => JsonObject;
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
