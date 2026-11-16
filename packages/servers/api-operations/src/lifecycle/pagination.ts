import type { PaginationDeclaration } from "../contracts/index.js";
import { shared } from "../shared/config.js";
import { isObject } from "../shared/json.js";
import { lifecycleConfig } from "./config.js";
import type { FailedRequest, LifecycleInput, LifecycleRequest, LifecycleResult, LifecycleResponse } from "./types.js";
import { active, bytes, clock, deadlineSignal, deletePath, failureCode, LifecycleError, pause, readPath, setPath, throttleWait } from "./support.js";
import { continuationControls, nextPageRequest } from "./continuation.js";

const { errors, stopReasons } = lifecycleConfig;

function pageMetadata(body: Record<string, unknown>, declaration: PaginationDeclaration): Record<string, unknown> {
  const metadata = JSON.parse(JSON.stringify(body)) as Record<string, unknown>;
  for (const path of [declaration.collectionPath, declaration.continuationUriPath, declaration.continuationTokenPath]) if (path !== undefined) deletePath(metadata, path);
  return metadata;
}

export async function followPagination(input: LifecycleInput): Promise<LifecycleResult> {
  const declaration = input.variant.pagination;
  if (declaration === undefined || input.contract.method !== shared.http.methods.get && input.contract.effect !== "read") throw new LifecycleError(errors.pagination_not_permitted);
  const now = clock(input);
  const started = now();
  const items: unknown[] = [];
  const seen = new Set<string>();
  const collectionMember = input.variant.root?.members?.find((member) => member.name === declaration.collectionPath);
  const settle = async (page: LifecycleResponse, number: number): Promise<LifecycleResponse> => input.page ? input.page(page, number) : page;
  const final = (status: number): boolean => status === input.variant.status;
  let response = await settle(input.response, 1);
  let metadata: Record<string, unknown> = {};
  let pages = 1;
  let requests = 0;
  let stopReason: string = stopReasons.end_of_results;
  let complete = false;
  let finished = false;
  let failure: FailedRequest | undefined;
  let last: LifecycleRequest | undefined;
  let throttled = 0;
  const waits: { page: number; wait_ms: number }[] = [];
  const aggregate = (): Record<string, unknown> => {
    const value = JSON.parse(JSON.stringify(metadata)) as Record<string, unknown>;
    if (!setPath(value, declaration.collectionPath, items)) throw new LifecycleError(errors.invalid_collection_path);
    return value;
  };
  pagination: for (;;) {
    active(input.signal);
    if (pages > 1 && response.status !== input.variant.status) {
      const wait = last !== undefined && throttled < (input.limits.page_throttle_retries ?? 0)
        ? throttleWait(response, input.limits, shared.http.headers.retry_after, input.limits.max_duration_ms - (now() - started)) : undefined;
      if (wait !== undefined && last !== undefined) {
        throttled += 1;
        waits.push({ page: pages, wait_ms: wait });
        await pause(wait, input);
        requests += 1;
        try { response = await settle(await input.dispatch(last, deadlineSignal(input.signal, input.limits.max_duration_ms - (now() - started)), { final }), pages); }
        catch (error) {
          if (input.signal?.aborted) throw error;
          pages -= 1;
          stopReason = stopReasons.page_unavailable;
          failure = failureCode(error);
          break;
        }
        continue;
      }
      pages -= 1;
      stopReason = stopReasons.page_refused;
      failure = { response };
      break;
    }
    if (response.status !== input.variant.status || !isObject(response.body)) throw new LifecycleError(errors.invalid_pagination_response);
    if (pages === 1) metadata = pageMetadata(response.body, declaration);
    const collection = readPath(response.body, declaration.collectionPath);
    if (!collection.present && collectionMember?.alwaysPresent !== false || collection.present && !Array.isArray(collection.value)) throw new LifecycleError(errors.invalid_pagination_collection);
    for (const item of collection.present ? collection.value as readonly unknown[] : []) {
      if (input.whole_pages !== true && items.length >= input.limits.max_items) {
        const remaining = continuationControls(response.body, declaration, input.limits);
        finished = remaining.uri === null && remaining.token === null;
        stopReason = stopReasons.max_items;
        break pagination;
      }
      items.push(item);
      if (bytes(aggregate()) > input.limits.max_response_bytes) {
        items.pop();
        stopReason = stopReasons.aggregate_limit;
        break pagination;
      }
    }
    const controls = continuationControls(response.body, declaration, input.limits);
    if (controls.uri === null && controls.token === null) { complete = true; break; }
    if (items.length >= input.limits.max_items) { stopReason = stopReasons.max_items; break; }
    if (pages >= input.limits.max_pages) { stopReason = stopReasons.max_pages; break; }
    const time = now();
    if (time < started || time - started >= input.limits.max_duration_ms) { stopReason = stopReasons.time_limit; break; }
    const request = nextPageRequest(controls, input.contract, declaration, input.request, input.limits);
    if (request === null) throw new LifecycleError(errors.invalid_pagination_continuation);
    const identity = JSON.stringify([request.url, request.body ?? null]);
    if (seen.has(identity)) throw new LifecycleError(errors.repeated_pagination_continuation);
    seen.add(identity);
    last = request;
    throttled = 0;
    active(input.signal);
    const pageSignal = deadlineSignal(input.signal, input.limits.max_duration_ms - (now() - started));
    requests += 1;
    try { response = await settle(await input.dispatch(request, pageSignal, { final }), pages + 1); }
    catch (error) {
      if (input.signal?.aborted) throw error;
      stopReason = stopReasons.page_unavailable;
      failure = failureCode(error);
      break;
    }
    pages += 1;
  }
  const aggregated: LifecycleResponse = { ...input.response, body: aggregate() };
  return {
    response: aggregated,
    complete,
    operation_complete: complete || finished,
    result_complete: complete,
    outcome: complete || finished ? "completed" : "in_progress",
    stop_reason: stopReason,
    follow_up_requests: requests,
    retry_safe: false,
    pages_fetched: pages,
    truncated: !complete,
    ...(failure === undefined ? {} : { failed_page: failure }),
    ...(waits.length ? { throttle_waits: waits } : {}),
  };
}
