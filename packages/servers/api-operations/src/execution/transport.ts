import type { LifecycleRequest, LifecycleResponse } from "../lifecycle/index.js";
import type { OperationExecutorInput, ProviderPolicy } from "../ports/index.js";
import type { StreamedBody } from "../requests/index.js";
import { shared } from "../shared/config.js";
import { runningDigest } from "../shared/digest.js";
import { pattern } from "../shared/pattern.js";
import type { InvocationContext } from "../ports/index.js";
import { executionConfig } from "./config.js";
import { contentWriter, isStreamed } from "./content.js";
import { active, OperationExecutorError } from "./errors.js";
import { errorStatus } from "./service-error.js";
import type { ResponseOverlay } from "./wire.js";

const codes = executionConfig.codes;
const transport = executionConfig.transport;
const http = shared.http;
const unsafeUrl = pattern(shared.patterns.unsafe_url_characters);
const lineBreak = pattern(shared.patterns.line_break);
const contentLength = pattern(transport.content_length);
const reservedHeaders = [http.headers.authorization, ...transport.reserved_request_headers];
const redirect = transport.redirect as RequestRedirect;

export interface TransportResponse extends LifecycleResponse {
  readonly media_type: string;
  readonly raw_text?: string;
}

export interface TransportObservation {
  attempted: number;
  last_status?: number;
  granted?: readonly string[];
  successful_write_response: boolean;
  readonly downloads: ReadableStream<Uint8Array>[];
}

function mediaTypeEssence(value: string): string {
  return value.split(transport.media_type_parameter_separator)[0]!.trim().toLowerCase();
}

const owners = new WeakMap<ReadableStream<Uint8Array>, Response>();

export function heldBody(response: Response): ReadableStream<Uint8Array> | null {
  if (!response.body) return null;
  const reader = response.body.getReader();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const chunk = await reader.read();
      if (chunk.done) controller.close();
      else controller.enqueue(chunk.value);
    },
    cancel: (reason) => reader.cancel(reason),
  }, { highWaterMark: 0 });
  owners.set(body, response);
  return body;
}

function download(response: Response, headers: Readonly<Record<string, string>>, mediaType: string, overlay: ResponseOverlay, observation: TransportObservation): TransportResponse {
  if (overlay.media_types !== undefined && !overlay.media_types.includes(mediaType)) {
    void response.body?.cancel().catch(() => undefined);
    throw new OperationExecutorError(codes.api_response_media_type_refused, { http_status: response.status, media_type: mediaType });
  }
  const body = heldBody(response);
  if (body) observation.downloads.push(body);
  return { status: response.status, headers, body, media_type: mediaType };
}

async function readBody(response: Response, maximum: number, deadline: AbortSignal): Promise<Buffer> {
  const lengthText = response.headers.get(http.headers.content_length);
  if (lengthText !== null && (!contentLength.test(lengthText) || !Number.isSafeInteger(Number(lengthText)) || Number(lengthText) > maximum)) {
    await response.body?.cancel().catch(() => undefined);
    throw new OperationExecutorError(codes.api_response_too_large, { http_status: response.status });
  }
  const chunks: Uint8Array[] = [];
  let length = 0;
  const reader = response.body?.getReader();
  if (reader) {
    try {
      while (true) {
        active(deadline);
        const chunk = await reader.read();
        if (chunk.done) break;
        length += chunk.value.byteLength;
        if (length > maximum) throw new OperationExecutorError(codes.api_response_too_large, { http_status: response.status });
        chunks.push(chunk.value);
      }
    } catch (error) {
      await reader.cancel().catch(() => undefined);
      if (error instanceof OperationExecutorError) throw error;
      throw new OperationExecutorError(codes.api_response_invalid, { http_status: response.status });
    } finally { reader.releaseLock(); }
  }
  return Buffer.concat(chunks, length);
}

interface Sending {
  changed: boolean;
}

function changed(sending: Sending): never {
  sending.changed = true;
  throw new OperationExecutorError(codes.file_changed, { message: executionConfig.files.messages.changed });
}

async function* fileBody(input: OperationExecutorInput, body: StreamedBody, sending: Sending, touch: () => void): AsyncGenerator<Uint8Array> {
  for (const part of body.parts) {
    if (part instanceof Uint8Array) { touch(); yield part; continue; }
    const digest = runningDigest();
    const writing = contentWriter(part.written);
    let read = 0;
    let last: Uint8Array | undefined;
    try {
      for await (const chunk of input.files.chunks(part.location)) {
        read += chunk.byteLength;
        if (read > part.bytes) changed(sending);
        digest.update(chunk);
        if (last?.byteLength) { touch(); yield last; }
        last = writing.push(chunk).wire;
      }
      last = Buffer.concat([last ?? new Uint8Array(), writing.end().wire]);
    } catch { changed(sending); }
    if (read !== part.bytes || digest.hex() !== part.sha256) changed(sending);
    touch();
    if (last.byteLength) yield last;
  }
}

function streamOf(source: AsyncGenerator<Uint8Array>): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const next = await source.next();
      if (next.done) controller.close();
      else controller.enqueue(next.value);
    },
    async cancel() { await source.return(undefined); },
  }, { highWaterMark: 0 });
}

async function unchanged(input: OperationExecutorInput, body: StreamedBody): Promise<void> {
  for (const part of body.parts) {
    if (part instanceof Uint8Array) continue;
    const found = await input.files.find(part.location).catch(() => undefined);
    if (found?.bytes !== part.bytes) throw new OperationExecutorError(codes.file_changed, { message: executionConfig.files.messages.changed });
  }
}

function idle(milliseconds: number): { readonly signal: AbortSignal; touch(): void } {
  const control = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const touch = (): void => {
    clearTimeout(timer);
    timer = setTimeout(() => control.abort(), milliseconds);
    timer.unref();
  };
  touch();
  return { signal: control.signal, touch };
}

export function createOperationTransport(input: OperationExecutorInput, context: InvocationContext, lane: "delegated" | "application", observation: TransportObservation) {
  const fetcher = input.fetch ?? globalThis.fetch;
  function policyFor(url: URL): ProviderPolicy {
    const matches = Object.values(input.providers).filter((provider) => provider.origins.includes(url.origin));
    if (!matches.length || matches.some((provider) => provider.resource !== matches[0]!.resource)) throw new OperationExecutorError(codes.endpoint_refused);
    return matches[0]!;
  }
  return async function dispatch(request: LifecycleRequest, signal?: AbortSignal, overlay: ResponseOverlay = {}): Promise<TransportResponse> {
    active(signal);
    const url = new URL(request.url);
    if (url.protocol !== http.scheme || url.username || url.password || url.hash || unsafeUrl.test(request.url)) throw new OperationExecutorError(codes.endpoint_refused);
    const provider = policyFor(url);
    const headers = new Headers(request.headers);
    for (const name of reservedHeaders) if (headers.has(name)) throw new OperationExecutorError(codes.request_header_refused);
    if (provider.optional === true && lane === "delegated") {
      let enabled: readonly string[] | undefined;
      try { enabled = await input.credentials.optional?.(provider.resource); } catch { enabled = undefined; }
      if (enabled === undefined) throw new OperationExecutorError(codes.optional_sign_in_not_enabled, { resource: provider.resource, reason: transport.optional_sign_in_refused });
    }
    let token: string;
    try {
      if (lane === "application") {
        if (!input.credentials.acquireApplication) throw new Error();
        token = await input.credentials.acquireApplication(provider.resource, context, signal);
      } else token = await input.credentials.acquire(provider.resource, context, signal);
      if (typeof token !== "string" || !token.trim() || lineBreak.test(token)) throw new Error();
    } catch { throw new OperationExecutorError(lane === "application" ? codes.application_identity_unavailable : codes.delegated_identity_unavailable); }
    if (lane === "delegated") {
      let held: readonly string[] | undefined;
      try { held = await input.credentials.granted?.(provider.resource, context); } catch { held = undefined; }
      if (held === undefined) delete observation.granted;
      else observation.granted = held;
    }
    active(signal);
    headers.set(http.headers.authorization, http.authorization_scheme + transport.authorization_separator + token);
    if (!headers.has(http.headers.accept)) headers.set(http.headers.accept, http.media_types.json);
    const body = request.body;
    const streamed = isStreamed(body) ? body : undefined;
    const memory = streamed === undefined ? body === undefined ? 0 : Buffer.byteLength(body as string | Uint8Array) : streamed.parts.reduce((total, part) => total + (part instanceof Uint8Array ? part.byteLength : 0), 0);
    if (memory > input.limits.request_max_bytes) throw new OperationExecutorError(codes.request_too_large);
    if (streamed !== undefined) await unchanged(input, streamed);
    const waiting = streamed === undefined ? undefined : idle(input.limits.request_timeout_ms);
    const sending: Sending = { changed: false };
    const timeout = waiting?.signal ?? AbortSignal.timeout(input.limits.request_timeout_ms);
    const bounds = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const control = new AbortController();
    const stop = () => control.abort(bounds.reason);
    bounds.onabort = stop;
    const deadline = control.signal;
    let response: Response;
    observation.attempted += 1;
    try {
      const content = streamed !== undefined && waiting !== undefined ? { body: streamOf(fileBody(input, streamed, sending, waiting.touch)), duplex: transport.stream_duplex }
        : body === undefined ? {} : { body: typeof body === "string" ? body : Buffer.from(body as Uint8Array) };
      response = await fetcher(url, { method: request.method, headers, redirect, signal: deadline, ...content } as RequestInit);
      waiting?.touch();
    } catch {
      if (sending.changed) throw new OperationExecutorError(codes.file_changed, { request_attempted: true, message: executionConfig.files.messages.changed });
      throw new OperationExecutorError(deadline.aborted ? codes.timeout_or_cancelled : codes.api_unavailable, { request_attempted: true, outcome_uncertain: request.method !== "GET" && request.method !== "HEAD" }); }
    observation.last_status = response.status;
    if (request.method !== "GET" && request.method !== "HEAD" && response.status >= http.success_status.minimum && response.status <= http.success_status.maximum) observation.successful_write_response = true;
    const resultHeaders: Record<string, string> = {};
    response.headers.forEach((value, key) => { resultHeaders[key.toLowerCase()] = value; });
    const mediaType = mediaTypeEssence(response.headers.get(http.headers.content_type) ?? "");
    const failed = errorStatus(response.status);
    if (request.method === http.methods.head || overlay.no_entity === true && !failed) {
      await response.body?.cancel().catch(() => undefined);
      return { status: response.status, headers: resultHeaders, body: null, media_type: mediaType };
    }
    if (!failed && (overlay.download?.(response.status) === true || overlay.final?.(response.status) === true)) {
      bounds.onabort = null;
      return download(response, resultHeaders, mediaType, overlay, observation);
    }
    const bytes = await readBody(response, input.limits.response_max_bytes, deadline);
    if (!bytes.byteLength) return { status: response.status, headers: resultHeaders, body: null, media_type: mediaType };
    if (!failed && overlay.media_types !== undefined && !overlay.media_types.includes(mediaType)) throw new OperationExecutorError(codes.api_response_media_type_refused, { http_status: response.status, media_type: mediaType });
    const isText = mediaType === http.media_types.json || mediaType.endsWith(transport.text_media.json_suffix) || mediaType.includes(transport.text_media.xml_marker) || mediaType.startsWith(transport.text_media.text_prefix);
    if (!isText) return { status: response.status, headers: resultHeaders, body: bytes, media_type: mediaType };
    let text: string;
    try { text = new TextDecoder(shared.text.decoder_label, { fatal: true }).decode(bytes); }
    catch {
      if (failed) return { status: response.status, headers: resultHeaders, body: bytes, media_type: mediaType };
      throw new OperationExecutorError(codes.api_response_invalid, { http_status: response.status });
    }
    if (mediaType.includes(transport.text_media.xml_marker)) return { status: response.status, headers: resultHeaders, body: text, raw_text: text, media_type: mediaType };
    try { return { status: response.status, headers: resultHeaders, body: JSON.parse(text), raw_text: text, media_type: mediaType }; }
    catch {
      if (failed) return { status: response.status, headers: resultHeaders, body: text, raw_text: text, media_type: mediaType };
      throw new OperationExecutorError(codes.api_response_invalid, { http_status: response.status });
    }
  };
}
