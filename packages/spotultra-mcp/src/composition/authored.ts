import type { McpServer } from "@modelcontextprotocol/server";
import { GatewayError, redacted, type JsonObject, type SearchToolDeclaration } from "@spotultra/gateway-core";
import type { ServerDataPaths } from "../data/setup.js";

export interface InvocationIdentity {
  readonly tenant_id: string;
  readonly account_id: string;
}

export interface CredentialFunctions {
  acquire(resource: string, context: InvocationIdentity, signal?: AbortSignal): Promise<string>;
  granted(resource: string, context: InvocationIdentity): Promise<readonly string[] | undefined>;
  optional(resource: string): Promise<readonly string[] | undefined>;
  acquireApplication(resource: string, context: InvocationIdentity, signal?: AbortSignal): Promise<string>;
}

export interface AuthoredServerRoots {
  readonly user_root?: string;
  readonly downloads_root?: string;
  readonly files_root?: string;
  readonly spool_root?: string;
  readonly catalog_root?: string;
  readonly runs_root?: string;
  readonly uncertain_root?: string;
}

export interface SpoolRegistry {
  sha256(value: string): string | undefined;
  owns(location: string): boolean;
  claim(value: string): Promise<string | undefined>;
  release(location: string): Promise<void>;
  readonly check_max_bytes: number;
}

export interface AuthoredServerInput extends AuthoredServerRoots {
  readonly corpus_root: string;
  readonly spool_registry?: SpoolRegistry;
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

export interface AuthoredServerPackage {
  readonly key: string;
  readonly takes: { readonly roots: Readonly<Record<string, string>>; readonly credentials: readonly string[] };
  start(input: AuthoredServerInput): Promise<StartedAuthoredServer>;
  failure(code: string, message: string): Error;
  reason(error: unknown): { readonly code: string; readonly message: string } | undefined;
  readonly search_tool?: SearchToolDeclaration;
  readonly spooled?: Readonly<Record<string, string>>;
}

export interface CompositionError {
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

export function authoredInput(selected: AuthoredServerPackage, paths: ServerDataPaths, corpusRoot: string, invocation: AuthoredServerInput["invocation"], credentials: CredentialFunctions, invalid: CompositionError, waitLimit: AuthoredServerInput["wait_limit"], spoolRegistry?: SpoolRegistry): AuthoredServerInput {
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
  return { ...roots, ...(roots.spool_root === undefined || spoolRegistry === undefined ? {} : { spool_registry: spoolRegistry }), corpus_root: corpusRoot, invocation, credentials: { acquire: credentials.acquire, ...given }, redact: (value) => redacted(value) as JsonObject, wait_limit: waitLimit };
}
