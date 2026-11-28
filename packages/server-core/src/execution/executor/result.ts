import { randomUUID } from "node:crypto";
import { dirname } from "node:path";
import type { LoadedOperationContract } from "../../contracts/index.js";
import type { FailedRequest, LifecycleResponse, LifecycleResult } from "../../lifecycle/index.js";
import type { DownloadedFile, RequestEnum } from "../../ports/index.js";
import type { InvocationContext } from "../../ports/index.js";
import { lifecycleConfig } from "../../lifecycle/config.js";
import { shared } from "../../shared/config.js";
import { executorConfig } from "./config.js";
import { dispositionFilename } from "../disposition.js";
import { watchBody } from "../download.js";
import { active, OperationExecutorError } from "../errors.js";
import { itemsOf, type ResponseCollection } from "../collection.js";
import { executionConfig } from "../config.js";
import { savedJson, scanSavedJson, type CollectionVisitor } from "../saved-json.js";
import type { PagedInventory } from "../paged-inventory.js";
import { contractStatus } from "../lifecycle.js";
import { declaresNoBody, isBinaryResponse, projectResponse } from "../projection.js";
import { attachedServiceError, errorFields } from "../service-error.js";
import type { ExecutorParts, SendPlan } from "./parts.js";

const codes = executorConfig.codes;
const results = executorConfig.results;
const textFiles = executorConfig.downloads.text_files;
const { page_filename: pageFilename, page_placeholder: pagePlaceholder, unreadable } = executorConfig.downloads;

export interface ResponseTarget {
  readonly contract: LoadedOperationContract;
  readonly enums: ReadonlyMap<number, RequestEnum>;
  readonly status: number;
}

async function responseTarget(parts: ExecutorParts, plan: SendPlan, result: LifecycleResult): Promise<ResponseTarget | undefined> {
  const operation = plan.operation;
  if (result.contract) {
    const linked = await parts.resolver.load(parts.resolver.providerForPlane(result.contract.plane), result.contract.spotultraId);
    return { contract: result.contract, enums: linked.enums, status: result.response.status };
  }
  if (result.response_contract_status !== undefined) return { contract: operation.contract, enums: operation.enums, status: result.response_contract_status };
  if (result.pages_fetched !== undefined) return { contract: operation.contract, enums: operation.enums, status: contractStatus(operation, result.response.status) };
  return undefined;
}

function mediaTypeOf(response: LifecycleResponse): string {
  return "media_type" in response && typeof response.media_type === "string" && response.media_type ? response.media_type : shared.http.media_types.octet_stream;
}

async function write(parts: ExecutorParts, plan: SendPlan, response: LifecycleResponse, filenames: readonly string[], folder?: string, signal?: AbortSignal): Promise<DownloadedFile> {
  if (!(response.body instanceof ReadableStream)) throw new OperationExecutorError(codes.download_incomplete, { http_status: response.status });
  const entry = plan.operation.entry;
  const body = watchBody(response.body);
  try {
    return await parts.input.downloads.write({ body: body.stream, plane: entry.provider, number: entry.reference_id, filenames, media_type: mediaTypeOf(response), ...(folder === undefined ? {} : { folder }) }, signal);
  } catch (error) {
    await body.stream.cancel().catch(() => undefined);
    if (signal?.aborted) throw new OperationExecutorError(codes.operation_cancelled);
    if (body.failed()) throw new OperationExecutorError(codes.download_incomplete, { http_status: response.status });
    throw error;
  }
}

function save(parts: ExecutorParts, plan: SendPlan, target: ResponseTarget, response: LifecycleResponse, signal?: AbortSignal): Promise<DownloadedFile> {
  const declared = target.contract.responseVariants.find((variant) => variant.status === target.status)?.privateArtifactOutput?.logicalFilename;
  const mediaType = mediaTypeOf(response);
  const filenames = [dispositionFilename(response.headers), declared, textFiles.find((rule) => mediaType.includes(rule.marker))?.filename].filter((name): name is string => typeof name === "string");
  return write(parts, plan, response, filenames, undefined, signal);
}

function streamingJson(file: DownloadedFile): boolean {
  return file.bytes > executionConfig.downloads.stream_json_after_bytes && textFiles.some((rule) => !rule.raw && file.media_type.includes(rule.marker));
}

function checkExplicitLimit(parts: ExecutorParts, file: DownloadedFile): void {
  const limit = parts.input.limits.response_max_bytes;
  if (limit !== undefined && file.bytes > limit) throw new OperationExecutorError(executionConfig.codes.api_response_too_large, { download: file });
}

export async function inline(parts: ExecutorParts, file: DownloadedFile, signal?: AbortSignal): Promise<unknown> {
  const rule = textFiles.find((candidate) => file.media_type.includes(candidate.marker));
  if (!rule) return undefined;
  active(signal);
  checkExplicitLimit(parts, file);
  try {
    if (streamingJson(file)) return await savedJson(parts.input.downloads, file, signal);
    const data = await parts.input.downloads.read(file);
    active(signal);
    const text = new TextDecoder(shared.text.decoder_label, { fatal: true }).decode(data);
    return rule.raw ? text : JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof TypeError && "code" in error && error.code === executionConfig.downloads.invalid_encoding_code) return undefined;
    throw error;
  }
}

export async function scanCollection(parts: ExecutorParts, file: DownloadedFile, collection: ResponseCollection, visit: CollectionVisitor, signal?: AbortSignal): Promise<unknown> {
  checkExplicitLimit(parts, file);
  if (streamingJson(file)) {
    try { return await scanSavedJson(parts.input.downloads, file, collection, visit, signal); }
    catch (error) { if (error instanceof SyntaxError) return undefined; throw error; }
  }
  const body = await inline(parts, file, signal);
  const records = itemsOf(body, collection);
  if (records) visit(body, records);
  return body;
}

function unreadableBody(response: LifecycleResponse, file: DownloadedFile): OperationExecutorError {
  const declared = response.headers[shared.http.headers.content_length];
  const reason = file.bytes > 0 ? unreadable.invalid : declared !== undefined && Number(declared) > 0 ? unreadable.lost : unreadable.empty;
  return new OperationExecutorError(codes.api_response_invalid, { http_status: response.status, body_unreadable: true, reason, media_type: file.media_type, content_length: declared ?? null, download: file });
}

export interface Pager {
  readonly files: DownloadedFile[];
  page(response: LifecycleResponse, number: number): Promise<LifecycleResponse>;
}

export function createPager(parts: ExecutorParts, plan: SendPlan, signal?: AbortSignal, inventory?: PagedInventory): Pager {
  const folder = randomUUID();
  const files: DownloadedFile[] = [];
  async function page(response: LifecycleResponse, number: number): Promise<LifecycleResponse> {
    const stream = response.body instanceof ReadableStream ? response.body : inventory?.status === response.status ? held(response) : undefined;
    if (!stream) return response;
    const file = await write(parts, plan, { ...response, body: stream }, [pageFilename.replace(pagePlaceholder, String(number))], folder, signal);
    const body = inventory?.status === response.status
      ? await inventory.preview((visit) => scanCollection(parts, file, inventory.collection, visit, signal))
      : await inline(parts, file, signal);
    if (body === undefined) throw unreadableBody(response, file);
    files.push(file);
    return { ...response, body };
  }
  return { files, page };
}

export interface StoredResponse {
  readonly target?: ResponseTarget;
  readonly file?: DownloadedFile;
  readonly pages?: readonly DownloadedFile[];
  readonly set_aside?: DownloadedFile;
  readonly body: unknown;
}

async function received(response: LifecycleResponse, body: ReadableStream<Uint8Array>, signal?: AbortSignal): Promise<ReadableStream<Uint8Array> | undefined> {
  const reader = body.getReader();
  const watch = AbortSignal.any(signal ? [signal] : []);
  watch.onabort = () => { void reader.cancel(watch.reason).catch(() => undefined); };
  try {
    for (;;) {
      active(watch);
      let chunk: ReadableStreamReadResult<Uint8Array>;
      try { chunk = await reader.read(); }
      catch { throw new OperationExecutorError(codes.download_incomplete, { http_status: response.status }); }
      active(watch);
      if (chunk.done) return undefined;
      if (chunk.value.byteLength === 0) continue;
      const opening = chunk.value;
      return new ReadableStream<Uint8Array>({
        start(controller) { controller.enqueue(opening); },
        async pull(controller) {
          const next = await reader.read();
          if (next.done) controller.close();
          else controller.enqueue(next.value);
        },
        cancel: (reason) => reader.cancel(reason),
      }, { highWaterMark: 0 });
    }
  } finally { watch.onabort = null; }
}

function held(response: LifecycleResponse): ReadableStream<Uint8Array> | undefined {
  const body = response.body;
  if (body === null || body === undefined) return undefined;
  const raw = "raw_text" in response && typeof response.raw_text === "string" ? response.raw_text : body;
  const bytes = raw instanceof Uint8Array ? raw : Buffer.from(typeof raw === "string" ? raw : JSON.stringify(raw), shared.text.encoding as BufferEncoding);
  return new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(bytes); controller.close(); } });
}

async function setAside(parts: ExecutorParts, plan: SendPlan, target: ResponseTarget, response: LifecycleResponse, pages: readonly DownloadedFile[], signal?: AbortSignal): Promise<StoredResponse> {
  const body = response.body instanceof ReadableStream ? await received(response, response.body, signal) : held(response);
  if (body === undefined) return { target, pages, body: null };
  const file = await save(parts, plan, target, { ...response, body }, signal);
  return { target, pages, set_aside: file, body: await inline(parts, file, signal) };
}

export async function store(parts: ExecutorParts, plan: SendPlan, result: LifecycleResult, signal?: AbortSignal, pages: readonly DownloadedFile[] = []): Promise<StoredResponse> {
  const target = await responseTarget(parts, plan, result);
  if (!target) return { body: result.response.body };
  if (declaresNoBody(target.contract, target.status)) return setAside(parts, plan, target, result.response, pages, signal);
  const binary = isBinaryResponse(target.contract, target.status);
  if (!binary && !(result.response.body instanceof ReadableStream)) return { target, pages, body: result.response.body };
  const file = await save(parts, plan, target, result.response, signal);
  if (binary) return { target, file, body: undefined };
  const body = await inline(parts, file, signal);
  if (body === undefined && textFiles.some((rule) => !rule.raw && file.media_type.includes(rule.marker))) throw unreadableBody(result.response, file);
  return { target, file, body };
}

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
