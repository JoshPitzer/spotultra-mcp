import { contractsConfig } from "../contracts/config.js";
import type { PaginationDeclaration } from "../contracts/index.js";
import { shared } from "../shared/config.js";
import { digestHex } from "../shared/digest.js";
import { isObject } from "../shared/json.js";
import { lifecycleConfig } from "./config.js";
import type { FailedRequest, LifecycleInput, LifecycleRequest, LifecycleResult, LifecycleResponse } from "./types.js";
import { active } from "./timing.js";
import { bytes, outcomes } from "./support.js";
import { deletePath, readPath, setPath } from "./paths.js";
import { failureCode, LifecycleError } from "./errors.js";
import { continuationControls, nextPageRequest } from "./continuation.js";
import { declaredNames, matchedMember } from "../shared/members.js";

const { errors, stopReasons } = lifecycleConfig;

function pageMetadata(body: Record<string, unknown>, declaration: PaginationDeclaration, collectionNames: readonly string[]): Record<string, unknown> {
  const metadata = JSON.parse(JSON.stringify(body)) as Record<string, unknown>;
  for (const path of [...collectionNames, declaration.continuationUriPath, declaration.continuationTokenPath]) if (path !== undefined) deletePath(metadata, path);
  return metadata;
}

function pageCollection(body: Record<string, unknown>, names: readonly string[], declared: ReadonlySet<string>): { readonly name?: string; readonly present: boolean; readonly value?: unknown } {
  const match = matchedMember(body, names, declared);
  if (match.ambiguous) throw new LifecycleError(errors.ambiguous_pagination_collection);
  return match.name === undefined ? { present: false } : { name: match.name, ...readPath(body, match.name) };
}

function pageControl(body: Record<string, unknown>, path: string | undefined, declared: ReadonlySet<string>): string | undefined {
  if (path === undefined || readPath(body, path).present) return path;
  const match = matchedMember(body, [path], declared);
  if (match.ambiguous) throw new LifecycleError(errors.misnamed_pagination_continuation);
  return match.name ?? path;
}

function pageDeclaration(body: Record<string, unknown>, declaration: PaginationDeclaration, declared: ReadonlySet<string>): PaginationDeclaration {
  const uri = pageControl(body, declaration.continuationUriPath, declared);
  const token = pageControl(body, declaration.continuationTokenPath, declared);
  return { ...declaration, ...(uri === undefined ? {} : { continuationUriPath: uri }), ...(token === undefined ? {} : { continuationTokenPath: token }) };
}

function undeclaredArray(body: Record<string, unknown>, declared: ReadonlySet<string>): boolean {
  return Object.entries(body).some(([key, value]) => !declared.has(key) && Array.isArray(value));
}

function continuationKey(request: LifecycleRequest): string {
  return digestHex(JSON.stringify([request.url, request.body ?? null]));
}

export function repeatedContinuation(seen: Set<string>, key: string): boolean {
  if (seen.has(key)) return true;
  seen.add(key);
  return false;
}

export async function followPagination(input: LifecycleInput & { readonly continuation_token_only_body?: boolean }): Promise<LifecycleResult> {
  const declaration = input.variant.pagination;
  if (declaration === undefined || input.contract.method !== shared.http.methods.get && input.contract.effect !== contractsConfig.grammar.read_effect) throw new LifecycleError(errors.pagination_not_permitted);
  const items: unknown[] = [];
  const seen = new Set<string>();
  const collectionMember = input.variant.root?.members?.find((member) => member.name === declaration.collectionPath);
  const collectionNames = [declaration.collectionPath, ...collectionMember?.aliases ?? []];
  const declared = new Set(declaredNames(input.variant.root?.members ?? []));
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
    if (repeatedContinuation(seen, continuationKey(request))) throw new LifecycleError(errors.repeated_pagination_continuation);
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
      const page = response.body;
      const controlled = pageDeclaration(page, declaration, declared);
      const collection = pageCollection(page, collectionNames, declared);
      if (pages === 1) {
        metadata = pageMetadata(page, controlled, collection.name === undefined ? collectionNames : [...collectionNames, collection.name]);
        if (!input.search && input.limits.max_response_bytes != null) aggregateBytes = bytes(aggregate());
      }
      if (!collection.present && collectionMember?.alwaysPresent !== false || collection.present && !Array.isArray(collection.value)) throw new LifecycleError(errors.invalid_pagination_collection);
      if (!collection.present && undeclaredArray(page, declared)) throw new LifecycleError(errors.misnamed_pagination_collection);
      const records = collection.present ? collection.value as readonly unknown[] : [];
      const searchControls = input.search ? continuationControls(page, controlled, input.limits) : undefined;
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
            const remaining = continuationControls(page, controlled, input.limits);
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
      const controls = searchControls ?? continuationControls(page, controlled, input.limits);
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
