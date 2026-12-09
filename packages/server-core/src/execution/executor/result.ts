import { dirname } from "node:path";
import type { FailedRequest, LifecycleResult } from "../../lifecycle/index.js";
import type { DownloadedFile, InvocationContext } from "../../ports/index.js";
import { lifecycleConfig } from "../../lifecycle/config.js";
import { executorConfig } from "./config.js";
import { projectResponse } from "../projection.js";
import { attachedServiceError, errorFields } from "../service-error.js";
import type { ExecutorParts, SendPlan } from "./parts.js";
import { store, type ResponseTarget, type StoredResponse } from "./response-storage/index.js";

export { store, type ResponseTarget, type StoredResponse } from "./response-storage/index.js";
export { createPager, type Pager } from "./response-storage/paging.js";
export { inline, scanCollection } from "./response-storage/saved.js";

const results = executorConfig.results;

function undeclaredBody(target: ResponseTarget, file: DownloadedFile): Readonly<Record<string, unknown>> {
  const { placeholders } = results;
  const note = results.undeclared_body.replace(placeholders.status, String(target.status)).replace(placeholders.media_type, file.media_type).replace(placeholders.bytes, String(file.bytes));
  return { note, media_type: file.media_type, bytes: file.bytes, download: file };
}

function savedDocument(stored: StoredResponse): Readonly<Record<string, unknown>> {
  const { target, file, pages = [], set_aside: aside } = stored;
  const first = pages[0];
  const paged = first === undefined ? {} : { download: { path: dirname(first.path), files: pages.map((page) => page.filename), media_type: first.media_type, bytes: pages.reduce((total, page) => total + page.bytes, 0) } };
  return { ...(file === undefined ? paged : { download: file }), ...(aside === undefined || target === undefined ? {} : { undeclared_body: undeclaredBody(target, aside) }) };
}

async function responseDocument(parts: ExecutorParts, plan: SendPlan, result: LifecycleResult, stored: StoredResponse, signal?: AbortSignal): Promise<{ readonly document: Readonly<Record<string, unknown>>; readonly truncated: boolean }> {
  const { target, file, body, set_aside: aside } = stored;
  if (!target) return { document: {}, truncated: false };
  if (file !== undefined && body === undefined) return { document: { download: file }, truncated: false };
  const wirePolicy = plan.operation.entry.wire_policy;
  const response = await projectResponse(parts.input, target.contract, { ...result.response, body: aside ?? body }, target.enums, plan.policy, {
    status: target.status, ...(plan.pageSearch ? { scanned_items: plan.pageSearch.scanned } : {}), ...(signal ? { signal } : {}),
    ...(result.pages_fetched === undefined ? {} : { collection_complete: result.complete }),
    ...(wirePolicy ? { wire_policy: wirePolicy } : {}),
  });
  return { document: { response, ...savedDocument(stored) }, truncated: response.truncated === true };
}

function failedRequest(parts: ExecutorParts, failure: FailedRequest): Readonly<Record<string, unknown>> {
  if (failure.response) return attachedServiceError(failure.response, parts.input.limits);
  return failure.code === undefined ? {} : { code: failure.code };
}

function failureDocument(parts: ExecutorParts, result: LifecycleResult): Readonly<Record<string, unknown>> {
  if (result.failed_page) return { page_error: failedRequest(parts, result.failed_page) };
  if (result.failed_poll) return { poll_error: failedRequest(parts, result.failed_poll) };
  if (result.outcome !== lifecycleConfig.outcomes.failed) return {};
  const fields = errorFields(result.response, parts.input.limits.json_max_depth);
  return Object.keys(fields).length ? { operation_error: fields } : {};
}

function outcomeOf(plan: SendPlan, result: LifecycleResult): Readonly<Record<string, unknown>> {
  const { response, contract: _contract, tracking, lost_tracking: lost, failed_page: _failedPage, failed_poll: _failedPoll, next_read: next, next_request: step, ...lifecycle } = result;
  const entry = plan.operation.entry;
  return { plane: entry.provider, id: entry.reference_id, operation_sha256: entry.contract_sha256, http_status: response.status, ...lifecycle, ...preconditionOf(plan), ...nextOf(next, results.result_read), ...nextOf(step, results.next_request), ...statusReadOf(tracking, results.status_read.text), ...statusReadOf(lost, results.status_read.lost_text) };
}

function nextOf(next: LifecycleResult["next_read"], names: typeof results.result_read): Readonly<Record<string, unknown>> {
  if (next === undefined) return {};
  return { [names.member]: { [names.id]: next.reference, ...(next.digest === undefined ? {} : { [names.operation_sha256]: next.digest }), [names.input]: next.values, [names.instruction]: names.text } };
}

function statusReadOf(tracking: LifecycleResult["tracking"], text: string): Readonly<Record<string, unknown>> {
  if (tracking?.reference === undefined || tracking.values === undefined) return {};
  const names = results.status_read;
  const expected = tracking.identity_at === undefined ? {} : { [names.expects]: { [tracking.identity_at]: tracking.identity } };
  return { [names.member]: { [names.id]: tracking.reference, [names.input]: tracking.values, ...expected, [names.instruction]: text } };
}

function preconditionOf(plan: SendPlan): Readonly<Record<string, unknown>> {
  const applied = plan.precondition;
  if (applied === undefined) return {};
  const names = results.precondition;
  const read = { [names.plane]: applied.plane, [names.id]: applied.id };
  if (!applied.applied) return { [names.member]: { [names.applied]: false, [names.http_status]: applied.http_status, [names.error_code]: applied.error_code, ...read } };
  return { [names.member]: { [names.applied]: true, [names.etag]: applied.etag, ...read } };
}

export function evidence(plan: SendPlan, result: LifecycleResult, stored?: StoredResponse): Readonly<Record<string, unknown>> {
  return { ...outcomeOf(plan, result), ...(stored === undefined ? {} : savedDocument(stored)) };
}

export async function finish(parts: ExecutorParts, plan: SendPlan, status: number, result: LifecycleResult, context: InvocationContext, signal?: AbortSignal, stored?: StoredResponse): Promise<Readonly<Record<string, unknown>>> {
  const tracking = result.tracking;
  const entry = plan.operation.entry;
  const resume = tracking
    ? { resume_token: parts.resumes.issue({ provider: entry.provider, id: entry.reference_id, source_digest: entry.contract_sha256, variant_status: status, tracking, policy: plan.policy, linked: plan.linked }, context) }
    : {};
  const projected = await responseDocument(parts, plan, result, stored ?? await store(parts, plan, result, signal), signal);
  return {
    ...outcomeOf(plan, result), ...resume, ...failureDocument(parts, result), ...projected.document,
    truncated: result.truncated === true || projected.truncated,
  };
}
