import { header, readPath, type LifecycleResponse } from "../lifecycle/index.js";
import type { OperationExecutorLimits } from "../ports/index.js";
import { shared } from "../shared/config.js";
import { executionConfig } from "./config.js";
import { OperationExecutorError } from "./errors.js";
import { xmlRecord } from "./xml.js";

const codes = executionConfig.codes;
const settings = executionConfig.service_errors;
const http = shared.http;

export function errorStatus(status: number): boolean {
  return status >= http.error_status.minimum && status <= http.error_status.maximum;
}

function document(body: unknown, maxDepth: number): unknown {
  if (typeof body !== "string") return body;
  try { return xmlRecord(body, maxDepth); } catch { return undefined; }
}

function first(body: unknown, paths: readonly string[]): string | number | undefined {
  for (const path of paths) {
    const member = readPath(body, path);
    if (typeof member.value === "string" && member.value || typeof member.value === "number" && Number.isFinite(member.value)) return member.value;
  }
  return undefined;
}

export function errorFields(response: LifecycleResponse, maxDepth: number): Readonly<Record<string, unknown>> {
  const body = document(response.body, maxDepth);
  const code = first(body, settings.code_paths) ?? settings.code_headers.map((name) => header(response, name)).find((value) => value);
  const message = first(body, settings.message_paths);
  return { ...(code === undefined ? {} : { error_code: code }), ...(message === undefined ? {} : { error_message: message }) };
}

function bodyText(response: LifecycleResponse): string {
  if ("raw_text" in response && typeof response.raw_text === "string") return response.raw_text;
  if (typeof response.body === "string") return response.body;
  if (response.body instanceof Uint8Array) return new TextDecoder(shared.text.decoder_label).decode(response.body);
  return "";
}

function cut(text: string, maxBytes: number): { readonly error_text: string; readonly error_text_truncated?: true } {
  const encoded = Buffer.from(text, shared.text.encoding as BufferEncoding);
  if (encoded.byteLength <= maxBytes) return { error_text: text };
  return { error_text: new TextDecoder(shared.text.decoder_label).decode(encoded.subarray(0, maxBytes)), error_text_truncated: true };
}

function serviceError(response: LifecycleResponse, maxDepth: number, maxTextBytes: number): Readonly<Record<string, unknown>> {
  const fields = errorFields(response, maxDepth);
  const text = Object.keys(fields).length ? "" : bodyText(response);
  const retryAfter = header(response, http.headers.retry_after);
  return { http_status: response.status, ...fields, ...(text ? cut(text, maxTextBytes) : {}), ...(retryAfter === undefined ? {} : { retry_after: retryAfter }) };
}

export function attachedServiceError(response: LifecycleResponse, limits: OperationExecutorLimits): Readonly<Record<string, unknown>> {
  return serviceError(response, limits.json_max_depth, settings.attached_text_max_bytes);
}

export function unmatchedResponse(response: LifecycleResponse, limits: OperationExecutorLimits): OperationExecutorError {
  if (!errorStatus(response.status)) return new OperationExecutorError(codes.response_contract_violation, { actual_http_status: response.status });
  return new OperationExecutorError(codes.api_error_response, serviceError(response, limits.json_max_depth, limits.result_max_bytes));
}
