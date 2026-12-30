import { fromJsonSchema, McpServer } from "@modelcontextprotocol/server";
import { ApiOperationsError, interleave, isObject, toolResult, type InvocationContext, type JsonObject, type OperationCredentialSource } from "@spotultra/server-core";
import { layoutConfig } from "../layout/config.js";
import { createWorkDispatcher } from "../dispatch.js";
import { workConfig } from "../work/config.js";
import { createCliRuntime, type CliRuntime } from "../runtime.js";
import { stepErrorOf, type StepError } from "../shared/errors.js";
import { toolHandlers } from "../tools/index.js";
import { serverConfig } from "./config.js";

const { identity, result, tools } = serverConfig;

interface ErrorReply {
  readonly error: StepError;
}

function errorResult(error: unknown): JsonObject {
  return { error: stepErrorOf(error) } satisfies ErrorReply;
}

function guidance(text: string): string {
  const { query_folder_marker: folderMarker, query_file_marker: fileMarker, wait_marker: waitMarker } = serverConfig.workSchema;
  const limits = layoutConfig.query_location_limits;
  return text.replaceAll(waitMarker, String(workConfig.wait_seconds)).replaceAll(folderMarker, String(limits.folder_characters)).replaceAll(fileMarker, String(limits.file_characters));
}

function subjectSchema(): JsonObject {
  const { subject } = serverConfig.workSchema;
  const { kind, project_kind: projectKind } = subject.properties;
  return {
    ...subject,
    properties: {
      ...subject.properties,
      kind: { ...kind, enum: Object.keys(layoutConfig.subjects) },
      project_kind: { ...projectKind, enum: layoutConfig.project_kinds },
    },
  };
}

function controlSchemas(): JsonObject {
  const { step, run_id: runId, start_token: startToken, hold_seconds: hold } = serverConfig.workSchema;
  const controls = workConfig.controls;
  return {
    [controls.subject]: subjectSchema(),
    [controls.run_id]: runId,
    [controls.start_token]: startToken,
    [controls.step]: { type: step.type, minimum: workConfig.default_step, maximum: step.maximum, description: interleave(step.description, [String(workConfig.default_step)]) },
    [controls.hold_seconds]: { ...hold, ...workConfig.hold_seconds },
  };
}

function schemaOf(schema: JsonObject): JsonObject {
  if (!isObject(schema.properties)) return schema;
  const filled = controlSchemas();
  const properties = Object.entries(schema.properties).map(([name, given]) => [name, isObject(given) && Object.keys(given).length === 0 ? filled[name] ?? given : given]);
  return { ...schema, properties: Object.fromEntries(properties) };
}

export function createCliServer(runtime: CliRuntime): McpServer {
  const handle = createWorkDispatcher(tools, toolHandlers, runtime);
  const server = new McpServer({ name: identity.name, version: identity.version }, { instructions: guidance(identity.instructions) });
  for (const tool of tools) {
    server.registerTool(tool.name, {
      description: guidance(tool.description),
      inputSchema: fromJsonSchema<JsonObject>(schemaOf(tool.input_schema as JsonObject)),
      annotations: tool.annotations,
    }, async (request, context) => {
      try {
        const reply = await handle(tool.key, request, context.mcpReq.signal);
        return toolResult(reply, isObject(reply.error), result.content_type as "text");
      } catch (error) {
        return toolResult(errorResult(error), true, result.content_type as "text");
      }
    });
  }
  return server;
}

interface AuthoredServerStart {
  readonly corpus_root: string;
  readonly uncertain_root?: string;
  readonly downloads_root?: string;
  readonly catalog_root?: string;
  readonly invocation: () => Promise<InvocationContext>;
  readonly credentials: OperationCredentialSource;
  readonly redact: (value: JsonObject) => JsonObject;
}

interface StartedAuthoredServer {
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
