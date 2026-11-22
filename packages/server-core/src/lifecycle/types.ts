import type { LoadedOperationContract, ReconciliationCompletion, ResponseVariant } from "../contracts/index.js";
import type { SqlTokenRequest, StreamedBody } from "../requests/index.js";

export interface LifecycleRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string | Uint8Array | StreamedBody;
  readonly sql_token?: SqlTokenRequest;
}

export interface LifecycleResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: unknown;
}

export interface LifecycleLimits {
  readonly max_pages: number;
  readonly max_items: number;
  readonly max_response_bytes: number;
  readonly max_duration_ms: number;
  readonly max_polls: number;
  readonly min_delay_ms: number;
  readonly max_delay_ms: number;
  readonly default_delay_ms: number;
  readonly page_throttle_retries?: number;
  readonly max_throttle_wait_ms?: number;
  readonly max_continuation_uri_bytes: number;
  readonly max_continuation_token_bytes: number;
  readonly max_continuation_query_names: number;
  readonly max_continuation_query_name_bytes: number;
}

export interface FabricLroPolicy {
  readonly status_path_template: string;
  readonly result_path_template: string;
  readonly operation_id_placeholder: string;
  readonly operation_id_header: string;
  readonly operation_id_pattern: string;
  readonly state_path: string;
  readonly pending_values: readonly unknown[];
  readonly succeeded_values: readonly unknown[];
  readonly failed_values: readonly unknown[];
  readonly status_http_statuses: readonly number[];
  readonly transient_result_statuses: readonly number[];
  readonly result_status_aliases: Readonly<Record<string, number>>;
}

export interface LinkedOperation {
  readonly contract: LoadedOperationContract;
  readonly digest?: string;
}

export interface ResponseIntake {
  readonly download?: (status: number) => boolean;
  readonly final?: (status: number) => boolean;
}

export type LifecycleDispatch = (request: LifecycleRequest, signal?: AbortSignal, intake?: ResponseIntake) => Promise<LifecycleResponse>;
export type LinkedResolver = (plane: string, id: string) => Promise<LinkedOperation>;
export type LinkedComposer = (operation: LinkedOperation, values: Readonly<Record<string, unknown>>) => LifecycleRequest | Promise<LifecycleRequest>;

export interface LifecycleServices {
  readonly dispatch: LifecycleDispatch;
  readonly signal?: AbortSignal;
  readonly now?: () => number;
  readonly sleep?: (milliseconds: number, signal?: AbortSignal) => Promise<void>;
  readonly page?: (response: LifecycleResponse, number: number) => Promise<LifecycleResponse>;
}

export interface LifecycleInput extends LifecycleServices {
  readonly contract: LoadedOperationContract;
  readonly variant: ResponseVariant;
  readonly request: LifecycleRequest;
  readonly response: LifecycleResponse;
  readonly limits: LifecycleLimits;
  readonly whole_pages?: boolean;
}

export interface ReconciliationTracking {
  readonly plane: string;
  readonly id: string;
  readonly contract_digest?: string;
  readonly request: LifecycleRequest;
  readonly completion: ReconciliationCompletion;
  readonly retry_after_ms: number;
}

export interface LifecycleResult {
  readonly response: LifecycleResponse;
  readonly contract?: LoadedOperationContract;
  readonly response_contract_status?: number;
  readonly complete: boolean;
  readonly operation_complete: boolean;
  readonly result_complete: boolean;
  readonly outcome: "completed" | "in_progress" | "failed" | "accepted_untrackable" | "succeeded_result_pending" | "succeeded_result_unavailable";
  readonly stop_reason: string;
  readonly follow_up_requests: number;
  readonly retry_safe: false;
  readonly operation_id?: string;
  readonly operation_status?: number;
  readonly result_status?: number;
  readonly polls_fetched?: number;
  readonly pages_fetched?: number;
  readonly truncated?: boolean;
  readonly retry_after_ms?: number;
  readonly tracking?: ReconciliationTracking;
  readonly failed_page?: FailedRequest;
  readonly throttle_waits?: readonly { readonly page: number; readonly wait_ms: number }[];
  readonly failed_poll?: FailedRequest;
}

export interface FailedRequest {
  readonly response?: LifecycleResponse;
  readonly code?: string;
}

export interface ReconciliationInput extends LifecycleInput {
  readonly values: Readonly<Record<string, unknown>>;
  readonly resolve: LinkedResolver;
  readonly compose: LinkedComposer;
  readonly defer_polling?: boolean;
  readonly single_poll?: boolean;
  readonly resume?: ReconciliationTracking;
  readonly retry_after_header: string;
}

export interface ConcurrencyInput extends LifecycleServices {
  readonly limits: LifecycleLimits;
  readonly expected_read_digest?: string;
  readonly contract: LoadedOperationContract;
  readonly request: LifecycleRequest;
  readonly values: Readonly<Record<string, unknown>>;
  readonly resolve: LinkedResolver;
  readonly compose: LinkedComposer;
}
