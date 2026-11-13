import { shared } from "../shared/config.js";
import { isObject } from "../shared/json.js";
import { lifecycleConfig } from "./config.js";
import type { LifecycleInput, LifecycleResult, LifecycleResponse } from "./types.js";
import { active, bytes, clock, deadlineSignal, LifecycleError, readPath, setPath } from "./support.js";
import { continuationControls, nextPageRequest } from "./continuation.js";

const { errors, stopReasons } = lifecycleConfig;

export async function followPagination(input: LifecycleInput): Promise<LifecycleResult> {
  const declaration = input.variant.pagination;
  if (declaration === undefined || input.contract.method !== shared.http.methods.get && input.contract.effect !== "read") throw new LifecycleError(errors.pagination_not_permitted);
  const now = clock(input);
  const started = now();
  const items: unknown[] = [];
  const seen = new Set<string>();
  const collectionMember = input.variant.root?.members?.find((member) => member.name === declaration.collectionPath);
  let response = input.response;
  let pages = 1;
  let requests = 0;
  let stopReason: string = stopReasons.end_of_results;
  let complete = false;
  const aggregate = (): Record<string, unknown> => {
    const value: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    if (!setPath(value, declaration.collectionPath, items)) throw new LifecycleError(errors.invalid_collection_path);
    return value;
  };
  pagination: for (;;) {
    active(input.signal);
    if (response.status !== input.variant.status || !isObject(response.body)) throw new LifecycleError(errors.invalid_pagination_response);
    const collection = readPath(response.body, declaration.collectionPath);
    if (!collection.present && collectionMember?.alwaysPresent !== false || collection.present && !Array.isArray(collection.value)) throw new LifecycleError(errors.invalid_pagination_collection);
    for (const item of collection.present ? collection.value as readonly unknown[] : []) {
      if (items.length >= input.limits.max_items) { stopReason = stopReasons.max_items; break pagination; }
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
    active(input.signal);
    requests += 1;
    response = await input.dispatch(request, deadlineSignal(input.signal, input.limits.max_duration_ms - (now() - started)));
    pages += 1;
  }
  const aggregated: LifecycleResponse = { ...input.response, body: aggregate() };
  return {
    response: aggregated,
    complete,
    operation_complete: complete,
    result_complete: complete,
    outcome: complete ? "completed" : "in_progress",
    stop_reason: stopReason,
    requests,
    retry_safe: false,
    pages_fetched: pages,
    truncated: !complete,
  };
}
