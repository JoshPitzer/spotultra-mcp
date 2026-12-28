import type { DelegatedScopes } from "../shared/permissions.js";
import type { LoadedOperationContract, ContractLoaderOptions } from "../contracts/index.js";
import type { InvocationContext } from "../shared/identity.js";
import type { JsonObject, JsonValue } from "../shared/json.js";
import type { Sleep } from "../shared/wait.js";
import type { LifecycleLimits, LongRunningPolicy } from "../lifecycle/index.js";
import type { ProjectionLimits } from "../responses/index.js";
import type { RequestLimits, RequestEnum } from "../requests/index.js";

export type { InvocationContext } from "../shared/identity.js";

export interface OperationEntry {
  readonly delegated_scopes?: DelegatedScopes;
  readonly id: string;
  readonly provider: string;
  readonly plane: string;
  readonly reference_id: string;
  readonly contract_path: string;
  readonly contract_sha256: string;
  readonly fixed_query?: Readonly<Record<string, string | number | boolean>>;
  readonly effect: "read" | "write";
  readonly execution_identity: string;
}

interface OperationCatalogSource {
  resolve(provider: string, id: string): Promise<OperationEntry>;
  readText(relativePath: string, maxBytes: number): Promise<string>;
}

export type GrantedScopes = readonly string[] | "unnamed";

export interface OperationCredentialSource {
  acquire(resource: string, context: InvocationContext, signal?: AbortSignal): Promise<string>;
  acquireApplication?(resource: string, context: InvocationContext, signal?: AbortSignal): Promise<string>;
  granted?(resource: string, context: InvocationContext): Promise<GrantedScopes | undefined>;
  optional?(resource: string): Promise<readonly string[] | undefined>;
}

export interface ProviderPolicy {
  readonly plane: string;
  readonly resource: string;
  readonly origins: readonly string[];
  readonly origin_patterns?: readonly { readonly source: string; readonly flags: string }[];
  readonly optional?: boolean;
  readonly location_hosts?: readonly { readonly source: string; readonly flags: string }[];
}

export interface OperationExecutorLimits {
  readonly enum_max_bytes: number;
  readonly value_directory_max_bytes: number;
  readonly response_max_bytes?: number;
  readonly ticket_ttl_ms?: number;
  readonly result_ttl_ms?: number;
  readonly max_results?: number;
  readonly max_tickets?: number;
  readonly json_max_depth: number;
  readonly requests: RequestLimits;
  readonly projection: ProjectionLimits;
}

export interface DownloadRequest {
  readonly body: ReadableStream<Uint8Array>;
  readonly plane: string;
  readonly number: string;
  readonly folder?: string;
  readonly filenames: readonly string[];
  readonly media_type: string;
}

export interface DownloadedFile {
  readonly path: string;
  readonly filename: string;
  readonly original_filename?: string;
  readonly media_type: string;
  readonly sha256: string;
  readonly bytes: number;
}

export interface OperationDownloadWriter {
  write(request: DownloadRequest, signal?: AbortSignal): Promise<DownloadedFile>;
  read(file: DownloadedFile): Promise<Uint8Array>;
  chunks?(file: DownloadedFile, signal?: AbortSignal): AsyncIterable<Uint8Array>;
}

export interface LocalFile {
  readonly path: string;
  readonly destination: string;
  readonly location: string;
  readonly bytes: number;
  readonly revision: string;
}

export type FileSet = { readonly folder: string } | { readonly files: readonly string[] };

export interface OperationFileReader {
  find(reference: string): Promise<LocalFile>;
  list(folder: string): AsyncIterable<LocalFile | undefined>;
  chunks(location: string, signal?: AbortSignal, start?: number, revision?: string): AsyncIterable<Uint8Array>;
}

export interface SpoolRegistry {
  sha256(value: string): string | undefined;
  owns(location: string): boolean;
  claim(value: string): Promise<string | undefined>;
  release(location: string): Promise<void>;
  readonly check_max_bytes: number;
}

export interface HeldText {
  readonly location: string;
  readonly bytes: number;
  readonly sha256: string;
}

export interface OperationSpool {
  readonly files: OperationFileReader;
  spooled(value: unknown): value is string;
  sha256(value: string): string | undefined;
  claim(token: string): Promise<LocalFile>;
  boundedText(token: string, limit: number): Promise<string | undefined>;
  expand(value: unknown): Promise<unknown>;
  text(file: HeldText): string | undefined;
  release(location: string): Promise<void>;
}

export interface InputEncoding {
  readonly member: string;
  readonly as: string;
  readonly when: { readonly member: string; readonly values: readonly string[] };
}

export interface ServiceDiagnostics {
  readonly code_paths: readonly string[];
  readonly message_paths: readonly string[];
  readonly code_headers: readonly string[];
  readonly id_headers: readonly string[];
  readonly detail_codes: readonly { readonly list: string; readonly code: string }[];
  readonly analysis_services: {
    readonly details_member: string;
    readonly code_member: string;
    readonly detail_member: string;
    readonly value_member: string;
    readonly analysis_services_code: string;
    readonly error_path: readonly string[];
    readonly message_code: string;
    readonly markup: { readonly source: string; readonly flags: string };
  };
}

export interface OperationExecutorInput {
  readonly diagnostics: ServiceDiagnostics;
  readonly catalog: OperationCatalogSource;
  readonly credentials: OperationCredentialSource;
  readonly providers: Readonly<Record<string, ProviderPolicy>>;
  readonly limits: OperationExecutorLimits;
  readonly lifecycle: LifecycleLimits;
  readonly longRunning?: LongRunningPolicy;
  readonly contract: ContractLoaderOptions;
  readonly bindings?: { resolve(name: string): Uint8Array | null };
  readonly downloads: OperationDownloadWriter;
  readonly files: OperationFileReader;
  readonly spool?: OperationSpool;
  readonly refusalValues?: (operation: string) => readonly unknown[];
  readonly encodings?: (operation: string) => readonly InputEncoding[] | undefined;
  readonly refusals?: (operation: string, values: unknown) => Readonly<Record<string, unknown>> | undefined;
  readonly misplaced?: (operation: string, contract: LoadedOperationContract, values: unknown) => Readonly<Record<string, unknown>> | undefined;
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
  readonly sleep?: Sleep;
}

export interface UpstreamToolRequest {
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

interface CapabilityMetrics {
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

export type InvocationStatus = "completed" | "accepted" | "in_progress" | "failed" | "refused" | "throttled" | "uncertain";

export interface InvocationTarget {
  readonly plane: string;
  readonly id: string;
  readonly values: Readonly<Record<string, unknown>>;
  readonly from_file?: Readonly<Record<string, unknown>>;
  readonly review?: {
    readonly key: string;
    readonly state: object;
    readonly signal: AbortSignal;
    readonly withinBudget: () => boolean;
    readonly authenticateBlocks: boolean;
    readonly expectedFile?: LocalFile;
  };
}

export interface ComposedInvocation {
  readonly plane: string;
  readonly id: string;
  readonly effect: "read" | "write";
  readonly display: Readonly<Record<string, unknown>>;
  readonly sha256: string;
  readonly review_sha256?: string;
}

export type ComposeAttempt = { readonly composed: ComposedInvocation } | { readonly error: Readonly<Record<string, unknown>> };

export interface InvocationContinuation {
  readonly composed: ComposedInvocation;
  readonly status: number;
  readonly operation_id?: string;
  readonly tracking?: unknown;
}

export interface InvocationOutcome {
  readonly status: InvocationStatus;
  readonly sent: boolean;
  readonly http_status?: number;
  readonly body?: unknown;
  readonly headers?: Readonly<Record<string, string>>;
  readonly located?: Readonly<Record<string, unknown>>;
  readonly complete?: boolean;
  readonly ended?: boolean;
  readonly retry_after_ms?: number;
  readonly result?: Readonly<Record<string, unknown>>;
  readonly error?: Readonly<Record<string, unknown>>;
  readonly continuation?: InvocationContinuation;
  readonly read_stop?: ReadStop;
  readonly pages?: number;
}

export interface ReadStop {
  readonly reason: string;
  readonly pages: number;
  readonly throttled: boolean;
  readonly retry_after_ms?: number;
  readonly page_error?: Readonly<Record<string, unknown>>;
}

export interface InvokeOptions {
  readonly read_limits?: Partial<LifecycleLimits>;
  readonly project?: Readonly<Record<string, unknown>>;
}

export interface OperationInvoker {
  compose(target: InvocationTarget): Promise<ComposeAttempt>;
  send(composed: ComposedInvocation, context: InvocationContext, signal: AbortSignal | undefined, options: InvokeOptions): Promise<InvocationOutcome>;
  resume(continuation: InvocationContinuation, context: InvocationContext, signal: AbortSignal | undefined, options: InvokeOptions): Promise<InvocationOutcome>;
  uncertainDecision(composed: ComposedInvocation, context: InvocationContext): Readonly<Record<string, string>> | undefined;
  uncertain(composed: ComposedInvocation, context: InvocationContext): boolean;
  release(composed: ComposedInvocation): void;
  files(named: FileSet): AsyncGenerator<LocalFile | undefined>;
}

export interface ResolvedExecutorForm {
  readonly reply: CapabilityExecution;
  readonly resolved?: { readonly contract: LoadedOperationContract; readonly document: Readonly<Record<string, unknown>> };
}

export interface OperationFormResolver {
  resolvedForm(input: unknown): Promise<ResolvedExecutorForm>;
}

export interface OperationExecutor {
  readonly invoker: OperationInvoker;
  form(input: unknown): Promise<CapabilityExecution>;
  send(input: unknown, context: InvocationContext, signal?: AbortSignal): Promise<CapabilityExecution>;
  read(input: unknown, context: InvocationContext, signal?: AbortSignal): Promise<CapabilityExecution>;
  close(): Promise<void>;
}

export type { RequestEnum };
