import { contractsConfig } from "../contracts/config.js";
import type { PaginationDeclaration } from "../contracts/index.js";
import { shared } from "../shared/config.js";
import { digestHex } from "../shared/digest.js";
import { isObject } from "../shared/json.js";
import { lifecycleConfig } from "./config.js";
import type { FailedRequest, LifecycleInput, LifecycleRequest, LifecycleResult, LifecycleResponse } from "./types.js";
import { active, bytes, deletePath, failureCode, LifecycleError, outcomes, readPath, setPath } from "./support.js";
import { continuationControls, nextPageRequest } from "./continuation.js";

const { errors, stopReasons } = lifecycleConfig;

function pageMetadata(body: Record<string, unknown>, declaration: PaginationDeclaration, collectionNames: readonly string[]): Record<string, unknown> {
  const metadata = JSON.parse(JSON.stringify(body)) as Record<string, unknown>;
  for (const path of [...collectionNames, declaration.continuationUriPath, declaration.continuationTokenPath]) if (path !== undefined) deletePath(metadata, path);
  return metadata;
}

function pageCollection(body: Record<string, unknown>, names: readonly string[]): { readonly present: boolean; readonly value?: unknown } {
  const found = names.map((name) => readPath(body, name)).filter((member) => member.present);
  if (found.length > 1) throw new LifecycleError(errors.ambiguous_pagination_collection);
  return found[0] ?? { present: false };
}

function undeclaredLike(body: Record<string, unknown>, expected: readonly string[], declared: ReadonlySet<string>): boolean {
  const wanted = new Set(expected.map((name) => name.toLowerCase()));
  return Object.keys(body).some((key) => !declared.has(key) && wanted.has(key.toLowerCase()));
}

function undeclaredArray(body: Record<string, unknown>, declared: ReadonlySet<string>): boolean {
  return Object.entries(body).some(([key, value]) => !declared.has(key) && Array.isArray(value));
}

function continuationKey(request: LifecycleRequest): string {
  return digestHex(JSON.stringify([request.url, request.body ?? null]));
}

export async function followPagination(input: LifecycleInput & { readonly continuation_token_only_body?: boolean }): Promise<LifecycleResult> {
  const declaration = input.variant.pagination;
  if (declaration === undefined || input.contract.method !== shared.http.methods.get && input.contract.effect !== contractsConfig.grammar.read_effect) throw new LifecycleError(errors.pagination_not_permitted);
  const items: unknown[] = [];
  const seen = new Set<string>();
  const collectionMember = input.variant.root?.members?.find((member) => member.name === declaration.collectionPath);
  const collectionNames = [declaration.collectionPath, ...collectionMember?.aliases ?? []];
  const declared = new Set((input.variant.root?.members ?? []).flatMap((member) => [member.name, ...member.aliases ?? []]));
  const controlPaths = [declaration.continuationUriPath, declaration.continuationTokenPath].filter((path): path is string => path !== undefined);
  const settle = async (page: LifecycleResponse, number: number): Promise<LifecycleResponse> => input.page ? input.page(page, number) : page;
  const final = (status: number): boolean => status === input.variant.status;
  let response = await settle(input.response, 1);
  let metadata: Record<string, unknown> = {};
  let aggregateBytes = 0;
  const emptyArrayBytes = bytes([]);
  let pages = 1;
  let requests = 0;
  let stopReason: string = stopReasons.end_of_results;
  let complete = false;
  let finished = false;
  let failure: FailedRequest | undefined;
  const aggregate = (): Record<string, unknown> => {
    const value = JSON.parse(JSON.stringify(metadata)) as Record<string, unknown>;
    if (!setPath(value, declaration.collectionPath, input.search?.matches ?? items)) throw new LifecycleError(errors.invalid_collection_path);
    return value;
  };
  const continuation = (controls: ReturnType<typeof continuationControls>) => {
    const request = nextPageRequest(controls, input.contract, declaration, input.request, input.limits, input.continuation_token_only_body);
    if (request === null) throw new LifecycleError(errors.invalid_pagination_continuation);
    if (seen.size === 0) seen.add(continuationKey(input.request));
    const identity = continuationKey(request);
    if (seen.has(identity)) throw new LifecycleError(errors.repeated_pagination_continuation);
    seen.add(identity);
    return request;
  };
  try {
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
        metadata = pageMetadata(response.body, declaration, collectionNames);
        if (!input.search && input.limits.max_response_bytes != null) aggregateBytes = bytes(aggregate());
      }
      const page = response.body;
      const collection = pageCollection(page, collectionNames);
      if (!collection.present && collectionMember?.alwaysPresent !== false || collection.present && !Array.isArray(collection.value)) throw new LifecycleError(errors.invalid_pagination_collection);
      if (!collection.present && (undeclaredLike(page, collectionNames, declared) || undeclaredArray(page, declared))) throw new LifecycleError(errors.misnamed_pagination_collection);
      if (controlPaths.some((path) => !readPath(page, path).present && undeclaredLike(page, [path], declared))) throw new LifecycleError(errors.misnamed_pagination_continuation);
      const records = collection.present ? collection.value as readonly unknown[] : [];
      const searchControls = input.search ? continuationControls(response.body, declaration, input.limits) : undefined;
      const searchNext = searchControls && (searchControls.uri !== null || searchControls.token !== null) ? continuation(searchControls) : undefined;
      if (input.search) {
        const reason = await input.search.visit(records);
        if (reason !== undefined) {
          stopReason = reason;
          finished = true;
          complete = searchNext === undefined;
          break;
        }
      } else {
        for (const item of records) {
          if (!input.whole_pages && input.limits.max_items != null && items.length >= input.limits.max_items) {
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
      }
      const controls = searchControls ?? continuationControls(response.body, declaration, input.limits);
      if (controls.uri === null && controls.token === null) { complete = true; break; }
      if (!input.search && input.limits.max_items != null && items.length >= input.limits.max_items) { stopReason = stopReasons.max_items; break; }
      if (!input.search && input.limits.max_pages != null && pages >= input.limits.max_pages) { stopReason = stopReasons.max_pages; break; }
      const request = searchNext ?? continuation(controls);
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
  } catch (error) {
    const failed = failureCode(error);
    if (!input.search || input.signal?.aborted || failed.code === undefined || pages === 1 && !(error instanceof LifecycleError)) throw error;
    failure = failed;
    stopReason = stopReasons.page_unavailable;
  }
  const aggregated: LifecycleResponse = { ...input.response, body: aggregate() };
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
