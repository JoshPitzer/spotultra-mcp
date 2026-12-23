import type { McpServer } from "@modelcontextprotocol/server";
import { GatewayError, isObject, redacted, type JsonObject, type JsonValue, type SearchToolDeclaration } from "@spotultra/gateway-core";
import type { CredentialFunctions, InvocationIdentity } from "../credentials/authored.js";
import type { ServerDataPaths } from "../data/setup.js";
import type { ExposedTool, ExposedToolDefinition } from "../shared/exposed-tool.js";


interface AuthoredServerRoots {
  readonly user_root?: string;
  readonly downloads_root?: string;
  readonly files_root?: string;
  readonly spool_root?: string;
  readonly catalog_root?: string;
  readonly runs_root?: string;
  readonly uncertain_root?: string;
}

interface SpoolRegistry {
  sha256(value: string): string | undefined;
  owns(location: string): boolean;
  claim(value: string): Promise<string | undefined>;
  release(location: string): Promise<void>;
  readonly check_max_bytes: number;
}

interface UpstreamToolRequest {
  readonly server: string;
  readonly tool: string;
  readonly arguments: JsonObject;
}

export type UpstreamToolReply =
  | { readonly state: "answered"; readonly is_error: boolean; readonly content: readonly JsonValue[] }
  | { readonly state: "failed"; readonly sent: boolean; readonly code: string; readonly message: string; readonly details: JsonObject };

export interface UpstreamToolPort {
  call(request: UpstreamToolRequest, signal?: AbortSignal): Promise<UpstreamToolReply>;
}

export interface AuthoredServerInput extends AuthoredServerRoots {
  readonly corpus_root: string;
  readonly spool_registry?: SpoolRegistry;
  readonly upstream_tools?: UpstreamToolPort;
  readonly invocation: (signal?: AbortSignal) => Promise<InvocationIdentity>;
  readonly credentials: Pick<CredentialFunctions, "acquire"> & Partial<CredentialFunctions>;
  readonly redact: (value: JsonObject) => JsonObject;
  readonly wait_limit: () => number | undefined;
}

const rootFields: Readonly<Record<keyof AuthoredServerRoots, true>> = { user_root: true, downloads_root: true, files_root: true, spool_root: true, catalog_root: true, runs_root: true, uncertain_root: true };

export interface StartedAuthoredServer {
  createServer(): McpServer;
  close(): Promise<void>;
}

export function exposedTool(selected: AuthoredServerPackage, server_id: string, name: string, missing: CompositionError): ExposedTool {
  const definition = selected.exposed_tool;
  if (definition === undefined) throw new GatewayError(missing.code, missing.message);
  const { description, input_schema, annotations } = definition;
  return { name, description, input_schema, annotations, target: { server_id, tool: definition.name } };
}

export interface AuthoredServerPackage {
  readonly key: string;
  readonly takes: { readonly roots: Readonly<Record<string, string>>; readonly credentials: readonly string[]; readonly upstream_tools?: boolean };
  start(input: AuthoredServerInput): Promise<StartedAuthoredServer>;
  failure(code: string, message: string): Error;
  reason(error: unknown): { readonly code: string; readonly message: string } | undefined;
  readonly exposed_tool?: ExposedToolDefinition;
  readonly search_tool?: SearchToolDeclaration;
  searchSchema?(): JsonObject;
  compactSearch?(reply: JsonObject): JsonObject;
  readonly spooled?: Readonly<Record<string, string>>;
}

interface CompositionError {
  readonly code: string;
  readonly message: string;
}

function credentialName(name: string, credentials: CredentialFunctions): name is keyof CredentialFunctions {
  return Object.hasOwn(credentials, name);
}

function rootKind(kind: string, paths: ServerDataPaths): kind is keyof ServerDataPaths {
  return Object.hasOwn(paths, kind);
}

function rootField(field: string): field is keyof AuthoredServerRoots {
  return Object.hasOwn(rootFields, field);
}

export function clientWaitLimit(waits: Readonly<Record<string, number>>, client: () => string | undefined): AuthoredServerInput["wait_limit"] {
  return () => {
    const name = client();
    return name !== undefined && Object.hasOwn(waits, name) ? waits[name] : undefined;
  };
}

export function authoredInput(selected: AuthoredServerPackage, paths: ServerDataPaths, corpusRoot: string, invocation: AuthoredServerInput["invocation"], credentials: CredentialFunctions, invalid: CompositionError, waitLimit: AuthoredServerInput["wait_limit"], upstreamTools: UpstreamToolPort, spoolRegistry?: SpoolRegistry): AuthoredServerInput {
  const roots: { -readonly [field in keyof AuthoredServerRoots]?: string } = {};
  for (const [field, kind] of Object.entries(selected.takes.roots)) {
    if (!rootField(field) || !rootKind(kind, paths)) throw new GatewayError(invalid.code, invalid.message);
    roots[field] = paths[kind];
  }
  const given: Partial<CredentialFunctions> = {};
  for (const name of selected.takes.credentials) {
    if (!credentialName(name, credentials)) throw new GatewayError(invalid.code, invalid.message);
    Object.assign(given, { [name]: credentials[name] });
  }
  return { ...roots, ...(roots.spool_root === undefined || spoolRegistry === undefined ? {} : { spool_registry: spoolRegistry }), ...(selected.takes.upstream_tools === true ? { upstream_tools: upstreamTools } : {}), corpus_root: corpusRoot, invocation, credentials: { acquire: credentials.acquire, ...given }, redact: (value) => redacted(value) as JsonObject, wait_limit: waitLimit };
}

export interface SearchParts {
  readonly dimensions_schema: JsonObject;
  compactSearch(reply: JsonObject): JsonObject;
}

export function searchParts(selected: AuthoredServerPackage, missing: { readonly schema: CompositionError; readonly compaction: CompositionError }): SearchParts | undefined {
  const declared = selected.search_tool;
  if (declared === undefined) return undefined;
  const properties = selected.searchSchema?.().properties;
  const schema = isObject(properties) ? properties[declared.dimensions_argument] : undefined;
  if (!isObject(schema)) throw new GatewayError(missing.schema.code, missing.schema.message);
  const compact = selected.compactSearch;
  if (compact === undefined) throw new GatewayError(missing.compaction.code, missing.compaction.message);
  return { dimensions_schema: schema, compactSearch: compact };
}
