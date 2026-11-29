import { applyConcurrency, followPagination, header, pollFabricOperation, reconcileAccepted, type FabricLroPolicy, type LifecycleDispatch, type LifecycleRequest, type LifecycleResponse, type LifecycleResult, type LinkedOperation, type PageSearch, type ReconciliationTracking } from "../lifecycle/index.js";
import { contractsConfig } from "../contracts/config.js";
import { lifecycleConfig } from "../lifecycle/config.js";
import type { OperationExecutorInput } from "../ports/index.js";
import { locationPrefix, LOCATIONS } from "../shared/addresses.js";
import { shared } from "../shared/config.js";
import { pattern } from "../shared/pattern.js";
import { composeResolved } from "./compose.js";
import { executionConfig } from "./config.js";
import { OperationExecutorError } from "./errors.js";
import { operationKey } from "./links.js";
import type { OperationResolver, ResolvedOperation } from "./resolve.js";
import { requiredScopes } from "./scopes.js";
import { serviceErrorCodes, unmatchedResponse } from "./service-error.js";

const http = shared.http;
const codes = executionConfig.codes;
const kinds = contractsConfig.grammar.lifecycle_kinds;
const outcomes = lifecycleConfig.outcomes;
const pathPrefix = locationPrefix(LOCATIONS.path);

export function linkedServices(input: OperationExecutorInput, resolver: OperationResolver) {
  const loaded = new Map<string, ResolvedOperation>();
  async function resolve(plane: string, id: string): Promise<LinkedOperation> {
    const provider = resolver.providerForPlane(plane);
    const operation = await resolver.load(provider, id);
    loaded.set(operationKey(plane, id), operation);
    return { contract: operation.contract, digest: operation.entry.contract_sha256, reference: operationKey(provider, id), locationHosts: (operation.provider?.location_hosts ?? []).map(pattern) };
  }
  function compose(operation: LinkedOperation, values: Readonly<Record<string, unknown>>): LifecycleRequest {
    const resolved = loaded.get(operationKey(operation.contract.plane, operation.contract.spotultraId));
    if (!resolved || resolved.contract !== operation.contract) throw new OperationExecutorError(codes.linked_operation_invalid);
    return composeResolved(input, resolved, values);
  }
  return { resolve, compose };
}

export type AppliedPrecondition =
  | { readonly applied: true; readonly etag: string; readonly plane: string; readonly id: string }
  | { readonly applied: false; readonly http_status: number; readonly error_code: string; readonly plane: string; readonly id: string };

export interface PreparedRequest {
  readonly request: LifecycleRequest;
  readonly precondition?: AppliedPrecondition;
}

export async function preconditionRequest(input: OperationExecutorInput, resolver: OperationResolver, operation: ResolvedOperation, request: LifecycleRequest, values: Readonly<Record<string, unknown>>, linked: Readonly<Record<string, string>>, dispatch: LifecycleDispatch, signal?: AbortSignal): Promise<PreparedRequest> {
  const reference = operation.contract.concurrency?.read;
  const expected = reference ? linked[operationKey(resolver.providerForPlane(reference.plane), reference.spotultraId)] : undefined;
  const error_codes = (response: LifecycleResponse) => serviceErrorCodes(response, input.limits.json_max_depth);
  const result = await applyConcurrency({ contract: operation.contract, request, values, dispatch, error_codes, limits: input.lifecycle, ...linkedServices(input, resolver), ...(signal ? { signal } : {}), ...(expected ? { expected_read_digest: expected } : {}) });
  const { applied, absent } = result;
  if (absent !== undefined) return { request: result.request, precondition: { applied: false, http_status: absent.status, error_code: absent.errorCode, plane: resolver.providerForPlane(absent.plane), id: absent.spotultraId } };
  if (applied === undefined) return { request: result.request };
  return { request: result.request, precondition: { applied: true, etag: applied.etag, plane: resolver.providerForPlane(applied.plane), id: applied.spotultraId } };
}

export function contractStatus(operation: ResolvedOperation, observed: number): number {
  const aliases = operation.entry.wire_policy?.response_status_aliases;
  const alias = aliases && typeof aliases === "object" && !Array.isArray(aliases) ? (aliases as Readonly<Record<string, unknown>>)[String(observed)] : undefined;
  if (typeof alias === "number" && operation.contract.responseVariants.some((variant) => variant.status === alias)) return alias;
  return observed;
}

export async function operationLifecycle(input: OperationExecutorInput, resolver: OperationResolver, operation: ResolvedOperation, request: LifecycleRequest, response: LifecycleResponse, values: Readonly<Record<string, unknown>>, dispatch: LifecycleDispatch, options: { readonly signal?: AbortSignal; readonly defer?: boolean; readonly once?: boolean; readonly follow?: boolean; readonly search?: PageSearch; readonly operation_id?: string; readonly resume?: ReconciliationTracking; readonly page?: (response: LifecycleResponse, number: number) => Promise<LifecycleResponse> } = {}): Promise<LifecycleResult> {
  const status = contractStatus(operation, response.status);
  const variant = operation.contract.responseVariants.find((candidate) => candidate.status === status);
  if (!variant) {
    const refused = unmatchedResponse(response, input.limits);
    throw new OperationExecutorError(refused.code, { ...refused.details, ...await requiredScopes(input, operation.entry, response.status) });
  }
  const shared = {
    contract: operation.contract, variant, request, response: status === response.status ? response : { ...response, status },
    limits: input.lifecycle, dispatch, ...(options.signal ? { signal: options.signal } : {}), ...(input.sleep ? { sleep: input.sleep } : {}), ...(options.page ? { page: options.page } : {}),
  };
  if (variant.lifecycle.kind === kinds.fabric_core_lro) {
    const policy = operation.provider.lifecycle?.[variant.lifecycle.kind];
    if (!policy || typeof policy !== "object") throw new OperationExecutorError(codes.lifecycle_configuration_required);
    return pollFabricOperation({ ...shared, policy: policy as unknown as FabricLroPolicy, ...(options.operation_id ? { operation_id: options.operation_id } : {}), ...(options.defer ? { defer_polling: true } : {}), ...(options.once ? { single_poll: true } : {}) });
  }
  if (variant.lifecycle.kind === kinds.accepted_with_reconciliation_read) {
    return reconcileAccepted({ ...shared, ...linkedServices(input, resolver), values, retry_after_header: http.headers.retry_after, ...(options.defer ? { defer_polling: true } : {}), ...(options.once ? { single_poll: true } : {}), ...(options.follow ? { follow_itself: true } : {}), ...(options.resume ? { resume: options.resume } : {}) });
  }
  if (variant.lifecycle.kind === kinds.accepted_untrackable) return { response, complete: false, operation_complete: false, result_complete: false, outcome: outcomes.accepted_untrackable as LifecycleResult["outcome"], stop_reason: variant.lifecycle.kind, follow_up_requests: 0, retry_safe: false, response_contract_status: status };
  const continuation = "continuation" in variant.lifecycle ? variant.lifecycle.continuation : undefined;
  const token = continuation === undefined ? undefined : header(response, continuation.header);
  if (continuation !== undefined && token) {
    const scope = Object.fromEntries(Object.entries(values).filter(([slot]) => slot.startsWith(pathPrefix)));
    const next = { reference: operationKey(operation.entry.provider, operation.entry.reference_id), digest: operation.entry.contract_sha256, values: { ...scope, [continuation.to]: token } };
    return { response, complete: false, operation_complete: false, result_complete: false, outcome: outcomes.continuation_pending as LifecycleResult["outcome"], stop_reason: lifecycleConfig.stopReasons.continuation_returned, follow_up_requests: 0, retry_safe: false, response_contract_status: status, next_request: next };
  }
  if (variant.pagination) return followPagination({
    ...shared,
    continuation_token_only_body: operation.entry.wire_policy?.continuation_token_only_body === true,
    ...(options.search ? { search: options.search } : {}),
  });
  return { response, complete: true, operation_complete: true, result_complete: true, outcome: outcomes.completed as LifecycleResult["outcome"], stop_reason: variant.lifecycle.kind, follow_up_requests: 0, retry_safe: false, response_contract_status: status };
}
