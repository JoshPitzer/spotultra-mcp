import type { LifecycleResponse } from "../../../lifecycle/index.js";
import type { DownloadedFile } from "../../../ports/index.js";
import { shared } from "../../../shared/config.js";
import { dispositionFilename } from "../../disposition.js";
import { watchBody } from "../../download.js";
import { active, OperationExecutorError } from "../../errors.js";
import { executorConfig } from "../config.js";
import type { ExecutorParts, SendPlan } from "../parts.js";
import type { ResponseTarget } from "./index.js";

const codes = executorConfig.codes;
const textFiles = executorConfig.downloads.text_files;
const { unreadable } = executorConfig.downloads;

function mediaTypeOf(response: LifecycleResponse): string {
  return "media_type" in response && typeof response.media_type === "string" && response.media_type ? response.media_type : shared.http.media_types.octet_stream;
}

export async function write(parts: ExecutorParts, plan: SendPlan, response: LifecycleResponse, filenames: readonly string[], folder?: string, signal?: AbortSignal): Promise<DownloadedFile> {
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

export function save(parts: ExecutorParts, plan: SendPlan, target: ResponseTarget, response: LifecycleResponse, signal?: AbortSignal): Promise<DownloadedFile> {
  const declared = target.contract.responseVariants.find((variant) => variant.status === target.status)?.privateArtifactOutput?.logicalFilename;
  const mediaType = mediaTypeOf(response);
  const filenames = [dispositionFilename(response.headers), declared, textFiles.find((rule) => mediaType.includes(rule.marker))?.filename].filter((name): name is string => typeof name === "string");
  return write(parts, plan, response, filenames, undefined, signal);
}

export function unreadableBody(response: LifecycleResponse, file: DownloadedFile): OperationExecutorError {
  const declared = response.headers[shared.http.headers.content_length];
  const reason = file.bytes > 0 ? unreadable.invalid : declared !== undefined && Number(declared) > 0 ? unreadable.lost : unreadable.empty;
  return new OperationExecutorError(codes.api_response_invalid, { http_status: response.status, body_unreadable: true, reason, media_type: file.media_type, content_length: declared ?? null, download: file });
}

export async function received(response: LifecycleResponse, body: ReadableStream<Uint8Array>, signal?: AbortSignal): Promise<ReadableStream<Uint8Array> | undefined> {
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

export function held(response: LifecycleResponse): ReadableStream<Uint8Array> | undefined {
  const body = response.body;
  if (body === null || body === undefined) return undefined;
  const raw = "raw_text" in response && typeof response.raw_text === "string" ? response.raw_text : body;
  const bytes = raw instanceof Uint8Array ? raw : Buffer.from(typeof raw === "string" ? raw : JSON.stringify(raw), shared.text.encoding as BufferEncoding);
  return new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(bytes); controller.close(); } });
}

