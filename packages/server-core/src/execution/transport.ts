import { lanes, type ExecutionLane } from "./identity.js";
import { Agent } from "undici";
import { setTimeout as wait } from "node:timers/promises";
import { statedThrottle, type LifecycleRequest, type LifecycleResponse } from "../lifecycle/index.js";
import type { OperationExecutorInput, OperationExecutorLimits, OperationFileReader, ProviderPolicy } from "../ports/index.js";
import type { BodyFile, StreamedBody } from "../requests/index.js";
import { requestsConfig } from "../requests/config.js";
import { shared } from "../shared/config.js";
import { digestHex, runningDigest } from "../shared/digest.js";
import { pattern } from "../shared/pattern.js";
import type { InvocationContext } from "../ports/index.js";
import { executionConfig } from "./config.js";
import { contentWriter, isStreamed, markCount, withMarksFilled } from "./content.js";
import { active, OperationExecutorError } from "./errors.js";
import { errorStatus, refusedServiceError } from "./service-error.js";
import type { ResponseOverlay } from "./wire.js";

const codes = executionConfig.codes;
const transport = executionConfig.transport;
const dispatcher = new Agent({ headersTimeout: transport.no_time_limit, bodyTimeout: transport.no_time_limit });
const http = shared.http;
const unsafeUrl = pattern(shared.patterns.unsafe_url_characters);
const lineBreak = pattern(shared.patterns.line_break);
const contentLength = pattern(transport.content_length);
const reservedHeaders = [http.headers.authorization, ...transport.reserved_request_headers];
const redirect = transport.redirect as RequestRedirect;
const sqlToken = executionConfig.sql_token;
const sqlTokenPattern = pattern(sqlToken.token);
const placeholder = requestsConfig.sql_token.placeholder;

function refuseToken(code: string, message: string, details: Readonly<Record<string, unknown>> = {}): never {
  throw new OperationExecutorError(code, { ...details, message });
}

function scrubbed(text: string, token: string): string {
  return text.split(token).join(sqlToken.withheld);
}

function filledText(bytes: Uint8Array, token: string): string | undefined {
  try { return scrubbed(new TextDecoder(shared.text.decoder_label, { fatal: true }).decode(bytes), token); } catch { return undefined; }
}

function jsonOrText(text: string): unknown {
  try { return JSON.parse(text); } catch { return text; }
}

async function filledResponse(response: Response, headers: Readonly<Record<string, string>>, mediaType: string, token: string, limits: OperationExecutorLimits, deadline: AbortSignal): Promise<TransportResponse> {
  const clean = Object.fromEntries(Object.entries(headers).map(([name, value]) => [name, scrubbed(value, token)]));
  const bytes = await readBody(response, limits.response_max_bytes, deadline);
  const text = bytes.byteLength ? filledText(bytes, token) : undefined;
  if (errorStatus(response.status)) {
    if (bytes.byteLength && text === undefined) refuseToken(codes.sql_token_service_refused, sqlToken.messages.service_refused, { http_status: response.status, request_attempted: true });
    const refused = { status: response.status, headers: clean, body: text === undefined ? null : jsonOrText(text), ...(text === undefined ? {} : { raw_text: text }) };
    refuseToken(codes.sql_token_service_refused, sqlToken.messages.service_refused, { ...refusedServiceError(refused, limits), request_attempted: true });
  }
  if (!bytes.byteLength) return { status: response.status, headers: clean, body: null, media_type: mediaType };
  if (text === undefined) refuseToken(codes.sql_token_response_refused, sqlToken.messages.response_refused, { http_status: response.status, request_attempted: true });
  let parsed: unknown;
  try { parsed = JSON.parse(text); }
  catch { refuseToken(codes.sql_token_response_refused, sqlToken.messages.response_refused, { http_status: response.status, request_attempted: true }); }
  return { status: response.status, headers: clean, body: parsed, raw_text: text, media_type: mediaType };
}

export interface TransportResponse extends LifecycleResponse {
  readonly media_type: string;
  readonly raw_text?: string;
}

export interface TransportObservation {
  attempted: number;
  write_attempted?: boolean;
  write_response_status?: number;
  earlier_write_verified?: boolean;
  original_write_http_status?: number;
  write_request_id?: string;
  verified_poll?: { readonly url: string; readonly response: TransportResponse };
  retry_decision?: Readonly<Record<string, string | boolean>>;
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

async function readBody(response: Response, maximum: number | undefined, deadline: AbortSignal): Promise<Buffer> {
  const lengthText = response.headers.get(http.headers.content_length);
  if (lengthText !== null && (!contentLength.test(lengthText) || !Number.isSafeInteger(Number(lengthText)) || maximum !== undefined && Number(lengthText) > maximum)) {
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
        if (maximum !== undefined && length > maximum) throw new OperationExecutorError(codes.api_response_too_large, { http_status: response.status });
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
  bytes: number;
}

function changed(sending: Sending): never {
  sending.changed = true;
  throw new OperationExecutorError(shared.codes.file_changed, { message: executionConfig.files.messages.changed });
}

async function* verifiedBlocks(chunks: AsyncIterable<Uint8Array>, size: number, hashes: readonly string[], sending: Sending): AsyncGenerator<Uint8Array> {
  const blockSize = executionConfig.files.authentication_block_bytes;
  let block = Buffer.alloc(Math.min(blockSize, size));
  let filled = 0;
  let remaining = size;
  let index = 0;
  for await (const chunk of chunks) {
    if (chunk.byteLength > remaining) changed(sending);
    remaining -= chunk.byteLength;
    for (let offset = 0; offset < chunk.byteLength;) {
      const length = Math.min(block.byteLength - filled, chunk.byteLength - offset);
      block.set(chunk.subarray(offset, offset + length), filled);
      offset += length;
      filled += length;
      if (filled !== block.byteLength) continue;
      if (digestHex(block) !== hashes[index]) changed(sending);
      index += 1;
      const unread = size - index * blockSize;
      if (unread <= 0) continue;
      yield block;
      block = Buffer.alloc(Math.min(blockSize, unread));
      filled = 0;
    }
  }
  if (remaining !== 0 || index !== hashes.length) changed(sending);
  if (block.byteLength) yield block;
}

function readerOf(input: OperationExecutorInput, part: BodyFile): OperationFileReader {
  if (part.spooled !== true) return input.files;
  if (input.spool === undefined) throw new OperationExecutorError(shared.codes.file_changed, { message: executionConfig.files.messages.changed });
  return input.spool.files;
}

async function* fileBody(input: OperationExecutorInput, body: StreamedBody, sending: Sending, signal: AbortSignal): AsyncGenerator<Uint8Array> {
  for (const part of body.parts) {
    if (part instanceof Uint8Array) { sending.bytes += part.byteLength; yield part; continue; }
    const digest = runningDigest();
    const writing = contentWriter(part.written);
    let read = 0;
    let last: Uint8Array | undefined;
    try {
      const chunks = readerOf(input, part).chunks(part.location, signal);
      const source = part.block_sha256 === undefined ? chunks : verifiedBlocks(chunks, part.bytes, part.block_sha256, sending);
      for await (const chunk of source) {
        read += chunk.byteLength;
        if (read > part.bytes) changed(sending);
        digest.update(chunk);
        if (last?.byteLength) { sending.bytes += last.byteLength; yield last; }
        last = writing.push(chunk).wire;
      }
      last = Buffer.concat([last ?? new Uint8Array(), writing.end().wire]);
    } catch (error) { if (signal.aborted) throw error; changed(sending); }
    if (read !== part.bytes || digest.hex() !== part.sha256) changed(sending);
    if (last.byteLength) { sending.bytes += last.byteLength; yield last; }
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
    const found = await readerOf(input, part).find(part.location).catch(() => undefined);
    if (found === undefined || found.bytes !== part.bytes || found.location !== part.location) throw new OperationExecutorError(shared.codes.file_changed, { message: executionConfig.files.messages.changed });
  }
}

export function createOperationTransport(input: OperationExecutorInput, context: InvocationContext, lane: ExecutionLane, observation: TransportObservation, write: boolean) {
  const fetcher = input.fetch ?? globalThis.fetch;
  function policyFor(url: URL): ProviderPolicy {
    const matches = Object.values(input.providers).filter((provider) => provider.origins.includes(url.origin));
    if (!matches.length || matches.some((provider) => provider.resource !== matches[0]!.resource)) throw new OperationExecutorError(codes.endpoint_refused);
    return matches[0]!;
  }
  const sleep = input.sleep ?? ((milliseconds: number, cancel?: AbortSignal) => wait(milliseconds, undefined, cancel === undefined ? {} : { signal: cancel }));
  async function dispatch(request: LifecycleRequest, signal?: AbortSignal, overlay: ResponseOverlay = {}): Promise<TransportResponse> {
    for (;;) {
      const response = await once(request, signal, overlay);
      const stated = statedThrottle(response.status, response.headers[http.headers.retry_after]);
      if (stated === undefined || overlay.evidenceCheck) return response;
      try { await sleep(stated, signal); }
      catch { throw new OperationExecutorError(codes.timeout_or_cancelled, { request_attempted: true }); }
    }
  }
  return dispatch;
  async function once(request: LifecycleRequest, signal?: AbortSignal, overlay: ResponseOverlay = {}): Promise<TransportResponse> {
    active(signal);
    const url = new URL(request.url);
    if (url.protocol !== http.scheme || url.username || url.password || url.hash || unsafeUrl.test(request.url)) throw new OperationExecutorError(codes.endpoint_refused);
    const provider = policyFor(url);
    const headers = new Headers(request.headers);
    for (const name of reservedHeaders) if (headers.has(name)) throw new OperationExecutorError(codes.request_header_refused);
    if (provider.optional === true && lane === lanes.delegated) {
      let enabled: readonly string[] | undefined;
      try { enabled = await input.credentials.optional?.(provider.resource); } catch { enabled = undefined; }
      if (enabled === undefined) throw new OperationExecutorError(codes.optional_sign_in_not_enabled, { resource: provider.resource, reason: transport.optional_sign_in_refused });
    }
    let token: string;
    try {
      if (lane === lanes.application) {
        if (!input.credentials.acquireApplication) throw new Error();
        token = await input.credentials.acquireApplication(provider.resource, context, signal);
      } else token = await input.credentials.acquire(provider.resource, context, signal);
      if (typeof token !== "string" || !token.trim() || lineBreak.test(token)) throw new Error();
    } catch { throw new OperationExecutorError(lane === lanes.application ? codes.application_identity_unavailable : codes.delegated_identity_unavailable); }
    if (lane === lanes.delegated) {
      let held: readonly string[] | undefined;
      try { held = await input.credentials.granted?.(provider.resource, context); } catch { held = undefined; }
      if (held === undefined) delete observation.granted;
      else observation.granted = held;
    }
    const fill = request.sql_token;
    let filledToken: string | undefined;
    let body = request.body;
    if (fill !== undefined) {
      if (lane !== lanes.delegated) refuseToken(codes.sql_token_identity_refused, sqlToken.messages.identity_refused);
      if (markCount(body, placeholder) !== fill.fills.length) refuseToken(codes.sql_token_unavailable, sqlToken.messages.unplaced);
      try { filledToken = await input.credentials.acquire(sqlToken.resource, context, signal); } catch { filledToken = undefined; }
      if (typeof filledToken !== "string" || !sqlTokenPattern.test(filledToken)) refuseToken(codes.sql_token_unavailable, sqlToken.messages.unavailable);
      const size = Buffer.byteLength(filledToken);
      if (fill.fills.some((entry) => entry.overhead + size > entry.limit)) refuseToken(codes.sql_token_too_large, sqlToken.messages.too_large);
      const filledBody = withMarksFilled(body as string | StreamedBody, placeholder, filledToken);
      body = filledBody;
      headers.set(http.headers.content_length, String(typeof filledBody === "string" ? Buffer.byteLength(filledBody) : filledBody.bytes));
    }
    active(signal);
    headers.set(http.headers.authorization, http.authorization_scheme + transport.authorization_separator + token);
    if (!headers.has(http.headers.accept)) headers.set(http.headers.accept, http.media_types.json);
    const streamed = isStreamed(body) ? body : undefined;
    if (streamed !== undefined) await unchanged(input, streamed);
    const sending: Sending = { changed: false, bytes: 0 };
    const bounds = AbortSignal.any(signal ? [signal] : []);
    active(bounds);
    const control = new AbortController();
    const stop = () => control.abort(bounds.reason);
    bounds.onabort = stop;
    const deadline = control.signal;
    const source = streamed !== undefined ? fileBody(input, streamed, sending, deadline) : undefined;
    let response: Response;
    observation.attempted += 1;
    const mutation = write && !http.read_methods.includes(request.method);
    if (mutation) {
      observation.write_attempted = true;
      delete observation.write_response_status;
      delete observation.write_request_id;
    }
    try {
      const content = source !== undefined ? { body: streamOf(source), duplex: transport.stream_duplex }
        : body === undefined ? {} : { body: typeof body === "string" ? body : Buffer.from(body as Uint8Array) };
      const sent: RequestInit & { readonly dispatcher: Agent } = { method: request.method, headers, redirect, signal: deadline, dispatcher, ...content } as RequestInit & { readonly dispatcher: Agent };
      response = await fetcher(url, sent);
    } catch {
      if (sending.changed) throw new OperationExecutorError(shared.codes.file_changed, { request_attempted: true, message: executionConfig.files.messages.changed });
      throw new OperationExecutorError(deadline.aborted ? codes.timeout_or_cancelled : codes.api_unavailable, { request_attempted: true, outcome_uncertain: request.method !== http.methods.get && request.method !== http.methods.head });
    } finally { await source?.return(undefined).catch(() => undefined); }
    if (streamed !== undefined && (sending.changed || !errorStatus(response.status) && sending.bytes !== streamed.bytes)) {
      await response.body?.cancel().catch(() => undefined);
      throw new OperationExecutorError(sending.changed ? shared.codes.file_changed : codes.api_unavailable, { request_attempted: true, outcome_uncertain: true, ...(sending.changed ? { message: executionConfig.files.messages.changed } : {}) });
    }
    observation.last_status = response.status;
    if (mutation) {
      observation.write_response_status = response.status;
      const requestId = response.headers.get(executionConfig.invoke.refresh_evidence.header);
      if (requestId) observation.write_request_id = requestId;
      else delete observation.write_request_id;
    }
    if (write && request.method !== http.methods.get && request.method !== http.methods.head && response.status >= http.success_status.minimum && response.status <= http.success_status.maximum) observation.successful_write_response = true;
    const resultHeaders: Record<string, string> = {};
    response.headers.forEach((value, key) => { resultHeaders[key.toLowerCase()] = value; });
    const mediaType = mediaTypeEssence(response.headers.get(http.headers.content_type) ?? "");
    if (fill !== undefined && filledToken !== undefined) return filledResponse(response, resultHeaders, mediaType, filledToken, input.limits, deadline);
    const failed = errorStatus(response.status);
    if (request.method === http.methods.head || !failed && (overlay.no_entity === true || overlay.headerTracked?.(response.status, resultHeaders) === true)) {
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
  }
}
