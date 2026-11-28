import { contractsConfig } from "../contracts/config.js";
import type { PaginationDeclaration } from "../contracts/index.js";
import { shared } from "../shared/config.js";
import { isObject } from "../shared/json.js";
import { lifecycleConfig } from "./config.js";
import type { FailedRequest, LifecycleInput, LifecycleResult, LifecycleResponse } from "./types.js";
import { active, bytes, deletePath, failureCode, LifecycleError, outcomes, readPath, setPath } from "./support.js";
import { continuationControls, nextPageRequest } from "./continuation.js";

const { errors, stopReasons } = lifecycleConfig;

function pageMetadata(body: Record<string, unknown>, declaration: PaginationDeclaration): Record<string, unknown> {
  const metadata = JSON.parse(JSON.stringify(body)) as Record<string, unknown>;
  for (const path of [declaration.collectionPath, declaration.continuationUriPath, declaration.continuationTokenPath]) if (path !== undefined) deletePath(metadata, path);
  return metadata;
}

export async function followPagination(input: LifecycleInput): Promise<LifecycleResult> {
  const declaration = input.variant.pagination;
  if (declaration === undefined || input.contract.method !== shared.http.methods.get && input.contract.effect !== contractsConfig.grammar.read_effect) throw new LifecycleError(errors.pagination_not_permitted);
  const items: unknown[] = [];
  const seen = new Set<string>();
  const collectionMember = input.variant.root?.members?.find((member) => member.name === declaration.collectionPath);
  const settle = async (page: LifecycleResponse, number: number): Promise<LifecycleResponse> => input.page ? input.page(page, number) : page;
  const final = (status: number): boolean => status === input.variant.status;
  let response = await settle(input.response, 1);
  let aggregate: Record<string, unknown> = {};
  let aggregateBytes = 0;
  const emptyArrayBytes = bytes([]);
  let pages = 1;
  let requests = 0;
  let stopReason: string = stopReasons.end_of_results;
  let complete = false;
  let finished = false;
  let failure: FailedRequest | undefined;
  pagination: for (;;) {
    active(input.signal);
    if (pages > 1 && response.status !== input.variant.status) {
      pages -= 1;
      stopReason = stopReasons.page_refused;
      failure = { response };
      break;
    }
    if (response.status !== input.variant.status || !isObject(response.body)) throw new LifecycleError(errors.invalid_pagination_response);
    if (pages === 1) {
      aggregate = pageMetadata(response.body, declaration);
      if (!setPath(aggregate, declaration.collectionPath, items)) throw new LifecycleError(errors.invalid_collection_path);
      if (input.limits.max_response_bytes != null) aggregateBytes = bytes(aggregate);
    }
    const collection = readPath(response.body, declaration.collectionPath);
    if (!collection.present && collectionMember?.alwaysPresent !== false || collection.present && !Array.isArray(collection.value)) throw new LifecycleError(errors.invalid_pagination_collection);
    for (const item of collection.present ? collection.value as readonly unknown[] : []) {
      if (input.whole_pages !== true && input.limits.max_items != null && items.length >= input.limits.max_items) {
        const remaining = continuationControls(response.body, declaration, input.limits);
        finished = remaining.uri === null && remaining.token === null;
        stopReason = stopReasons.max_items;
        break pagination;
      }
      if (input.limits.max_response_bytes != null) {
        const itemBytes = bytes([item]) - emptyArrayBytes;
        aggregateBytes += itemBytes + (items.length === 0 ? 0 : 1);
        if (aggregateBytes > input.limits.max_response_bytes) {
          stopReason = stopReasons.aggregate_limit;
          break pagination;
        }
      }
      items.push(item);
    }
    const controls = continuationControls(response.body, declaration, input.limits);
    if (controls.uri === null && controls.token === null) { complete = true; break; }
    if (input.limits.max_items != null && items.length >= input.limits.max_items) { stopReason = stopReasons.max_items; break; }
    if (input.limits.max_pages != null && pages >= input.limits.max_pages) { stopReason = stopReasons.max_pages; break; }
    const request = nextPageRequest(controls, input.contract, declaration, input.request, input.limits);
    if (request === null) throw new LifecycleError(errors.invalid_pagination_continuation);
    const identity = JSON.stringify([request.url, request.body ?? null]);
    if (seen.has(identity)) throw new LifecycleError(errors.repeated_pagination_continuation);
    seen.add(identity);
    active(input.signal);
    requests += 1;
    try { response = await settle(await input.dispatch(request, input.signal, { final }), pages + 1); }
    catch (error) {
      if (input.signal?.aborted) throw error;
      stopReason = stopReasons.page_unavailable;
      failure = failureCode(error);
      break;
    }
    pages += 1;
  }
  const aggregated: LifecycleResponse = { ...input.response, body: aggregate };
  return {
    response: aggregated,
    complete,
    operation_complete: complete || finished,
    result_complete: complete,
    outcome: complete || finished ? outcomes.completed : outcomes.in_progress,
    stop_reason: stopReason,
    follow_up_requests: requests,
    retry_safe: false,
    pages_fetched: pages,
    truncated: !complete,
    ...(failure === undefined ? {} : { failed_page: failure }),
  };
}
