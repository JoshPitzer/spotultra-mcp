import type { LifecycleRequest, LifecycleResponse } from "../lifecycle/index.js";
import type { OperationExecutorInput } from "../ports/index.js";
import { shared } from "../shared/config.js";
import { pattern } from "../shared/pattern.js";
import { executionConfig } from "./config.js";
import { active, OperationExecutorError } from "./errors.js";
import { errorStatus, refusedServiceError } from "./service-error.js";
import type { ResponseOverlay } from "./wire.js";

const codes = executionConfig.codes;
const transport = executionConfig.transport;
const http = shared.http;
const contentLength = pattern(transport.content_length);
const sqlToken = executionConfig.sql_token;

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

async function filledResponse(response: Response, headers: Readonly<Record<string, string>>, mediaType: string, token: string, input: OperationExecutorInput, deadline: AbortSignal): Promise<TransportResponse> {
  const { limits, diagnostics } = input;
  const clean = Object.fromEntries(Object.entries(headers).map(([name, value]) => [name, scrubbed(value, token)]));
  const bytes = await readBody(response, limits.response_max_bytes, deadline);
  const text = bytes.byteLength ? filledText(bytes, token) : undefined;
  if (errorStatus(response.status)) {
    if (bytes.byteLength && text === undefined) refuseToken(codes.sql_token_service_refused, sqlToken.messages.service_refused, { http_status: response.status, request_attempted: true });
    const refused = { status: response.status, headers: clean, body: text === undefined ? null : jsonOrText(text), ...(text === undefined ? {} : { raw_text: text }) };
    refuseToken(codes.sql_token_service_refused, sqlToken.messages.service_refused, { ...refusedServiceError(refused, limits, diagnostics), request_attempted: true });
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

function mediaTypeEssence(value: string): string {
  return value.split(transport.media_type_parameter_separator)[0]!.trim().toLowerCase();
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

export async function decodeResponse(response: Response, request: LifecycleRequest, overlay: ResponseOverlay, input: OperationExecutorInput, deadline: AbortSignal, filled: boolean, filledToken: string | undefined, download: (headers: Readonly<Record<string, string>>, mediaType: string) => TransportResponse): Promise<TransportResponse> {
  const resultHeaders: Record<string, string> = {};
  response.headers.forEach((value, key) => { resultHeaders[key.toLowerCase()] = value; });
  const mediaType = mediaTypeEssence(response.headers.get(http.headers.content_type) ?? "");
  if (filled && filledToken !== undefined) return filledResponse(response, resultHeaders, mediaType, filledToken, input, deadline);
  const failed = errorStatus(response.status);
  if (request.method === http.methods.head || !failed && (overlay.no_entity === true || overlay.headerTracked?.(response.status, resultHeaders) === true)) {
    await response.body?.cancel().catch(() => undefined);
    return { status: response.status, headers: resultHeaders, body: null, media_type: mediaType };
  }
  if (!failed && (overlay.download?.(response.status) === true || overlay.final?.(response.status) === true)) {
    return download(resultHeaders, mediaType);
  }
  const bytes = await readBody(response, input.limits.response_max_bytes, deadline);
  if (!bytes.byteLength) return { status: response.status, headers: resultHeaders, body: null, media_type: mediaType };
  if (!failed && overlay.media_types?.(response.status)?.includes(mediaType) === false) throw new OperationExecutorError(codes.api_response_media_type_refused, { http_status: response.status, media_type: mediaType });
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
