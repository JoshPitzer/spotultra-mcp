import type { ContractLoaderOptions } from "../contracts/index.js";
import type { LifecycleLimits } from "../lifecycle/index.js";
import type { ProjectionLimits } from "../responses/index.js";
import type { RequestLimits, RequestEnum } from "../requests/index.js";

export interface InvocationContext {
  readonly tenant_id: string;
  readonly account_id: string;
}

export interface OperationEntry {
  readonly id: string;
  readonly provider: string;
  readonly plane: string;
  readonly reference_id: string;
  readonly contract_path: string;
  readonly contract_sha256: string;
  readonly fixed_query?: Readonly<Record<string, string | number | boolean>>;
  readonly wire_policy?: Readonly<Record<string, unknown>>;
  readonly effect: "read" | "write";
  readonly execution_identity: string;
  readonly summary?: string;
}

export interface OperationCatalogSource {
  resolve(provider: string, id: string): Promise<OperationEntry>;
  readText(relativePath: string, maxBytes: number): Promise<string>;
}

export interface OperationCredentialSource {
  acquire(resource: string, context: InvocationContext, signal?: AbortSignal): Promise<string>;
  acquireApplication?(resource: string, context: InvocationContext, signal?: AbortSignal): Promise<string>;
}

export interface ProviderPolicy {
  readonly plane: string;
  readonly resource: string;
  readonly origins: readonly string[];
  readonly lifecycle?: Readonly<Record<string, unknown>>;
}

export interface OperationExecutorLimits {
  readonly enum_max_bytes: number;
  readonly value_directory_max_bytes: number;
  readonly request_timeout_ms: number;
  readonly response_max_bytes: number;
  readonly request_max_bytes: number;
  readonly result_max_bytes: number;
  readonly ticket_ttl_ms: number;
  readonly max_tickets: number;
  readonly json_max_depth: number;
  readonly requests: RequestLimits;
  readonly projection: ProjectionLimits;
}

export interface ArtifactSource {
  readonly binding: string;
  readonly filename: string;
  readonly media_type: string;
  readonly bytes: Uint8Array;
  readonly sha256: string;
}

export interface OperationArtifactStore {
  read(binding: string, context: InvocationContext, signal?: AbortSignal): Promise<ArtifactSource>;
  write(input: { readonly body: ReadableStream<Uint8Array>; readonly filename: string; readonly media_type: string; readonly operation_id: string; readonly contract_sha256: string }, context: InvocationContext, signal?: AbortSignal): Promise<Readonly<Record<string, unknown>>>;
}

export interface OperationExecutorInput {
  readonly catalog: OperationCatalogSource;
  readonly credentials: OperationCredentialSource;
  readonly providers: Readonly<Record<string, ProviderPolicy>>;
  readonly limits: OperationExecutorLimits;
  readonly lifecycle: LifecycleLimits;
  readonly contract: ContractLoaderOptions;
  readonly bindings?: { resolve(name: string): Uint8Array | null };
  readonly artifacts?: OperationArtifactStore;
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
  readonly sleep?: (milliseconds: number, signal?: AbortSignal) => Promise<void>;
}

export interface CapabilityMetrics {
  readonly durationMs: number;
  readonly inputBytes: number;
  readonly outputBytes: number;
  readonly statusCode: number;
  readonly count: number;
  readonly success: boolean;
  readonly truncated: boolean;
}

export interface CapabilityExecution {
  readonly outcome: "succeeded" | "refused";
  readonly code: string | null;
  readonly text: string;
  readonly metrics: CapabilityMetrics;
}

export interface OperationExecutor {
  form(input: unknown): Promise<CapabilityExecution>;
  compose(input: unknown, context: InvocationContext, signal?: AbortSignal): Promise<CapabilityExecution>;
  send(input: unknown, context: InvocationContext, signal?: AbortSignal): Promise<CapabilityExecution>;
  close(): Promise<void>;
}

export type { RequestEnum };
