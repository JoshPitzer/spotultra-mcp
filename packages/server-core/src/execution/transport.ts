import { lanes, type ExecutionLane } from "./identity.js";
import { Agent } from "undici";
import { serviceWait } from "../shared/wait.js";
import { statedThrottle, type LifecycleRequest } from "../lifecycle/index.js";
import type { OperationExecutorInput, ProviderPolicy } from "../ports/index.js";
import type { StreamedBody } from "../requests/index.js";
import { shared } from "../shared/config.js";
import { pattern } from "../shared/pattern.js";
import type { InvocationContext } from "../ports/index.js";
import { executionConfig } from "./config.js";
import { isStreamed } from "./content.js";
import { active, OperationExecutorError } from "./errors.js";
import { fileBody, readerOf, type Sending } from "./file-body.js";
import { errorStatus } from "./service-error.js";
import type { ResponseOverlay } from "./wire.js";
import { filledRequest, requestToken } from "./request-credentials.js";
import { decodeResponse, type TransportResponse } from "./response-decoder.js";

export type { TransportResponse } from "./response-decoder.js";

const codes = executionConfig.codes;
const transport = executionConfig.transport;
const dispatcher = new Agent({ headersTimeout: transport.no_time_limit, bodyTimeout: transport.no_time_limit });
const http = shared.http;
const unsafeUrl = pattern(shared.patterns.unsafe_url_characters);
const reservedHeaders = [http.headers.authorization, ...transport.reserved_request_headers];
const redirect = transport.redirect as RequestRedirect;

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
  async function dispatch(request: LifecycleRequest, signal?: AbortSignal, overlay: ResponseOverlay = {}): Promise<TransportResponse> {
    for (;;) {
      const response = await once(request, signal, overlay);
      const stated = statedThrottle(response.status, response.headers[http.headers.retry_after]);
      if (stated === undefined || overlay.evidenceCheck) return response;
      try { await serviceWait(stated, signal, input.sleep); }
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
    const token = await requestToken(input, context, lane, provider, signal);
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
      ({ body, filledToken } = await filledRequest(input, context, lane, fill, body, headers, signal));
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
    return decodeResponse(response, request, overlay, input, deadline, fill !== undefined, filledToken, (headers, mediaType) => {
      bounds.onabort = null;
      return download(response, headers, mediaType, overlay, observation);
    });
  }
}
