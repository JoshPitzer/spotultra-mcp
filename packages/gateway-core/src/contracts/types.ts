export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };
export type JsonObject = { [key: string]: JsonValue };

export interface UpstreamDefinition {
  readonly id: string;
  readonly source?: "shipped" | "user";
  readonly kind: "microsoft" | "spotultra";
  readonly name: string;
  readonly description: string;
  readonly endpoint: string;
  readonly resource: string | null;
  readonly context: readonly string[];
  readonly discovery?: string;
  readonly keywords: readonly string[];
  readonly requirements: readonly string[];
  readonly search_tool?: SearchToolDeclaration;
}

export interface SearchToolDeclaration {
  readonly name: string;
  readonly query_argument: string;
  readonly limit_argument?: string;
}

export interface ResolvedUpstream {
  readonly definition: UpstreamDefinition;
  readonly context: Readonly<Record<string, string>>;
  readonly endpoint: string;
  readonly connection_key: string;
}

export interface UpstreamTool {
  readonly name: string;
  readonly title?: string;
  readonly description?: string;
  readonly inputSchema: JsonObject;
  readonly outputSchema?: JsonObject;
  readonly annotations?: JsonObject;
}

export interface UpstreamProvider {
  listTools(target: ResolvedUpstream, signal?: AbortSignal): Promise<readonly UpstreamTool[]>;
  callTool(target: ResolvedUpstream, tool: string, input: JsonObject, signal?: AbortSignal, definition?: UpstreamTool): Promise<JsonObject>;
  close(): Promise<void>;
}

export interface DiagnosticStore {
  save(diagnostic: JsonObject): Promise<string>;
}

export interface CredentialProvider {
  acquire(resource: string, signal?: AbortSignal): Promise<string>;
}

export interface GatewayLimits {
  readonly diagnostic_inline_bytes: number;
  readonly json_max_depth: number;
  readonly search_results: number;
  readonly server_search_results: number;
  readonly max_page_size: number;
  readonly summary_chars: number;
}

export interface UpstreamLimits {
  readonly connect_timeout_ms: number;
  readonly client_library_longest_timer_ms: number;
  readonly max_catalog_pages: number;
  readonly max_tools: number;
  readonly max_connections: number;
  readonly max_concurrent_requests: number;
  readonly idle_timeout_ms: number;
}

export interface GatewayRequest {
  readonly mode: "search" | "describe" | "call";
  readonly query?: string;
  readonly server_id?: string;
  readonly tool?: string;
  readonly schema_sha256?: string;
  readonly arguments?: JsonObject;
  readonly context?: Readonly<Record<string, string>>;
  readonly offset?: number;
  readonly limit?: number;
  readonly tools?: readonly string[];
}

export interface Gateway {
  execute(request: unknown, signal?: AbortSignal): Promise<JsonObject>;
}
