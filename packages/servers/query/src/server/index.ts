import { fromJsonSchema, McpServer, type ToolAnnotations } from "@modelcontextprotocol/server";
import { ApiOperationsError, loadOperationCorpus, toolResult, validInvocationContext, type InvocationContext, type JsonObject, type OperationCredentialSource, type UpstreamToolPort } from "@spotultra/server-core";
import { createQueryCapability, type QueryCapability, type QueryRequest, type ReadRequest } from "../capability.js";
import { errors, refuse } from "../shared/errors.js";
import { serverConfig } from "./config.js";
import { errorReply } from "./errors.js";
import { canonical, readsResult } from "./forms.js";

const { identity, result, tools, default_rows: defaultRows, default_rows_marker: defaultRowsMarker } = serverConfig;
const contentType = result.content_type as "text";

interface ToolDefinition {
  readonly key: string;
  readonly name: string;
  readonly exposed: boolean;
  readonly description: string;
  readonly input_schema: JsonObject;
  readonly annotations: ToolAnnotations;
}

type QueryTools = Pick<QueryCapability, "run" | "read">;
type Invocation = (signal?: AbortSignal) => Promise<InvocationContext>;

const definitions = tools.map((tool) => ({ ...tool, input_schema: JSON.parse(JSON.stringify(tool.input_schema).replaceAll(defaultRowsMarker, String(defaultRows))) as JsonObject }) satisfies ToolDefinition);
const exposed: ToolDefinition | undefined = definitions.find((tool) => tool.exposed);

const handlers: ReadonlyMap<string, (capability: QueryTools, request: JsonObject, context: InvocationContext, signal: AbortSignal) => Promise<JsonObject>> = new Map(Object.entries({
  query: (capability: QueryTools, request: JsonObject, context: InvocationContext, signal: AbortSignal) => readsResult(request)
    ? capability.read(request as unknown as ReadRequest, context, signal)
    : capability.run(request as unknown as QueryRequest, context, signal),
}));

async function caller(invocation: Invocation, signal: AbortSignal): Promise<InvocationContext> {
  const context = await invocation(signal);
  if (!validInvocationContext(context)) refuse(errors.identity_invalid);
  return { tenant_id: context.tenant_id.toLowerCase(), account_id: context.account_id };
}

export function createQueryServer(capability: QueryTools, invocation: Invocation): McpServer {
  const server = new McpServer({ name: identity.name, version: identity.version }, { instructions: identity.instructions });
  for (const tool of definitions) {
    const handle = handlers.get(tool.key) ?? refuse(errors.tools_unmatched);
    server.registerTool(tool.name, {
      description: tool.description,
      inputSchema: fromJsonSchema<JsonObject>(tool.input_schema),
      annotations: tool.annotations,
    }, async (request, context) => {
      try {
        const signal = context.mcpReq.signal;
        return toolResult(await handle(capability, canonical(request), await caller(invocation, signal), signal), false, contentType);
      } catch (error) {
        return toolResult(errorReply(error), true, contentType);
      }
    });
  }
  return server;
}

interface AuthoredServerStart {
  readonly corpus_root: string;
  readonly downloads_root?: string;
  readonly uncertain_root?: string;
  readonly invocation: Invocation;
  readonly credentials: OperationCredentialSource;
  readonly upstream_tools?: UpstreamToolPort;
}

interface StartedAuthoredServer {
  createServer(): McpServer;
  close(): Promise<void>;
}

export const queryServer = Object.freeze({
  key: identity.key,
  takes: identity.takes,
  ...(exposed === undefined ? {} : { exposed_tool: exposed }),
  async start(input: AuthoredServerStart): Promise<StartedAuthoredServer> {
    const { corpus_root: root, downloads_root: downloads, uncertain_root: uncertain, upstream_tools: upstream, credentials, invocation } = input;
    if (downloads === undefined || upstream === undefined) refuse(errors.roots_missing);
    const corpus = await loadOperationCorpus({ corpus_root: root });
    const capability = await createQueryCapability({ corpus, credentials, downloads_root: downloads, upstream_tools: upstream, ...(uncertain === undefined ? {} : { uncertain_root: uncertain }) });
    return Object.freeze({ createServer: () => createQueryServer(capability, invocation), close: () => capability.close() });
  },
  failure: (code: string, message: string): Error => new ApiOperationsError(code, message),
  reason: (error: unknown): { readonly code: string; readonly message: string } | undefined => error instanceof ApiOperationsError ? { code: error.code, message: error.message } : undefined,
});
