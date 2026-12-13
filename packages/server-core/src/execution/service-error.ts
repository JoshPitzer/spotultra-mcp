import { header, readPath, type LifecycleResponse } from "../lifecycle/index.js";
import { responsesConfig } from "../responses/config.js";
import { statusDiagnostic } from "../responses/index.js";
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

function bounded(value: string | number, maxBytes: number): { readonly text: string | number; readonly truncated: boolean } {
  if (typeof value === "number") return { text: value, truncated: false };
  const encoded = Buffer.from(value, shared.text.encoding as BufferEncoding);
  if (encoded.byteLength <= maxBytes) return { text: value, truncated: false };
  return { text: new TextDecoder(shared.text.decoder_label).decode(encoded.subarray(0, maxBytes)), truncated: true };
}

export function serviceErrorCodes(response: LifecycleResponse, maxDepth: number): readonly string[] {
  const body = document(response.body, maxDepth);
  const carried = settings.code_paths.map((path) => readPath(body, path).value);
  for (const detail of settings.detail_codes) {
    const list = readPath(body, detail.list).value;
    if (Array.isArray(list)) for (const entry of list) carried.push(readPath(entry, detail.code).value);
  }
  carried.push(...settings.code_headers.map((name) => header(response, name)));
  return [...new Set(carried.filter((code): code is string => typeof code === "string" && code.length > 0))];
}

function serviceErrorCode(response: LifecycleResponse, maxDepth: number): string | number | undefined {
  return first(document(response.body, maxDepth), settings.code_paths) ?? settings.code_headers.map((name) => header(response, name)).find((value) => value);
}

export function errorFields(response: LifecycleResponse, maxDepth: number): Readonly<Record<string, unknown>> {
  const code = serviceErrorCode(response, maxDepth);
  const message = first(document(response.body, maxDepth), settings.message_paths);
  const shortCode = code === undefined ? undefined : bounded(code, settings.code_max_bytes);
  const shortMessage = message === undefined ? undefined : bounded(message, settings.message_max_bytes);
  return {
    ...(shortCode === undefined ? {} : { error_code: shortCode.text }),
    ...(shortMessage === undefined ? {} : { error_message: shortMessage.text, ...(shortMessage.truncated ? { error_message_truncated: true } : {}) }),
  };
}

function bodyText(response: LifecycleResponse): string {
  if ("raw_text" in response && typeof response.raw_text === "string") return response.raw_text;
  if (typeof response.body === "string") return response.body;
  if (response.body instanceof Uint8Array) return new TextDecoder(shared.text.decoder_label).decode(response.body);
  return "";
}

function cut(text: string, maxBytes: number | undefined): { readonly error_text: string; readonly error_text_truncated?: true } {
  if (maxBytes === undefined) return { error_text: text };
  const encoded = Buffer.from(text, shared.text.encoding as BufferEncoding);
  if (encoded.byteLength <= maxBytes) return { error_text: text };
  return { error_text: new TextDecoder(shared.text.decoder_label).decode(encoded.subarray(0, maxBytes)), error_text_truncated: true };
}

function requestIds(response: LifecycleResponse): Readonly<Record<string, string>> {
  return Object.fromEntries(settings.id_headers.flatMap((name) => {
    const value = header(response, name);
    return value ? [[name, value]] : [];
  }));
}

function serviceError(response: LifecycleResponse, maxDepth: number, maxTextBytes: number | undefined): Readonly<Record<string, unknown>> {
  const fields = errorFields(response, maxDepth);
  const text = bodyText(response);
  const retryAfter = header(response, http.headers.retry_after);
  const ids = requestIds(response);
  return { http_status: response.status, ...fields, ...(text ? cut(text, maxTextBytes) : {}), ...(Object.keys(ids).length === 0 ? {} : { request_ids: ids }), ...(retryAfter === undefined ? {} : { retry_after: retryAfter }) };
}

export function attachedServiceError(response: LifecycleResponse, limits: OperationExecutorLimits): Readonly<Record<string, unknown>> {
  return serviceError(response, limits.json_max_depth, settings.attached_text_max_bytes);
}

export function refusedServiceError(response: LifecycleResponse, limits: OperationExecutorLimits): Readonly<Record<string, unknown>> {
  return serviceError(response, limits.json_max_depth, undefined);
}

export function unmatchedResponse(response: LifecycleResponse, limits: OperationExecutorLimits): OperationExecutorError {
  if (!errorStatus(response.status)) return new OperationExecutorError(responsesConfig.codes.refusals.response_contract_violation, { actual_http_status: response.status, diagnostic: statusDiagnostic(response.status) });
  return new OperationExecutorError(codes.api_error_response, refusedServiceError(response, limits));
}
