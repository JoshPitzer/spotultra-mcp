import { header, readPath, type LifecycleResponse } from "../lifecycle/index.js";
import { responsesConfig } from "../responses/config.js";
import { statusDiagnostic } from "../responses/index.js";
import type { OperationExecutorLimits, ServiceDiagnostics } from "../ports/index.js";
import { valueAt } from "../shared/addresses.js";
import { shared } from "../shared/config.js";
import { pattern } from "../shared/pattern.js";
import { executionConfig } from "./config.js";
import { OperationExecutorError } from "./errors.js";
import { xmlRecord } from "./xml.js";

const codes = executionConfig.codes;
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

export function serviceErrorCodes(response: LifecycleResponse, maxDepth: number, selectors: ServiceDiagnostics): readonly string[] {
  const body = document(response.body, maxDepth);
  const carried = selectors.code_paths.map((path) => readPath(body, path).value);
  for (const detail of selectors.detail_codes) {
    const list = readPath(body, detail.list).value;
    if (Array.isArray(list)) for (const entry of list) carried.push(readPath(entry, detail.code).value);
  }
  carried.push(...selectors.code_headers.map((name) => header(response, name)));
  return [...new Set(carried.filter((code): code is string => typeof code === "string" && code.length > 0))];
}

function serviceErrorCode(response: LifecycleResponse, maxDepth: number, selectors: ServiceDiagnostics): string | number | undefined {
  return first(document(response.body, maxDepth), selectors.code_paths) ?? selectors.code_headers.map((name) => header(response, name)).find((value) => value);
}

function detailedMessage(body: unknown, settings: ServiceDiagnostics["analysis_services"]): string | undefined {
  const details = valueAt(body, [...settings.error_path, settings.details_member]);
  if (!Array.isArray(details)) return undefined;
  const messages = details.filter((detail) => valueAt(detail, [settings.code_member]) === settings.message_code)
    .map((detail) => valueAt(detail, [settings.detail_member, settings.value_member]));
  return messages.find((message) => typeof message === "string")?.replaceAll(pattern(settings.markup), "");
}

export function errorFields(response: LifecycleResponse, maxDepth: number, selectors: ServiceDiagnostics): Readonly<Record<string, unknown>> {
  const code = serviceErrorCode(response, maxDepth, selectors);
  const body = document(response.body, maxDepth);
  const message = first(body, selectors.message_paths) ?? detailedMessage(body, selectors.analysis_services);
  return { ...(code === undefined ? {} : { error_code: code }), ...(message === undefined ? {} : { error_message: message }) };
}

function bodyText(response: LifecycleResponse): string {
  if ("raw_text" in response && typeof response.raw_text === "string") return response.raw_text;
  if (typeof response.body === "string") return response.body;
  if (response.body instanceof Uint8Array) return new TextDecoder(shared.text.decoder_label).decode(response.body);
  return "";
}

function requestIds(response: LifecycleResponse, selectors: ServiceDiagnostics): Readonly<Record<string, string>> {
  return Object.fromEntries(selectors.id_headers.flatMap((name) => {
    const value = header(response, name);
    return value ? [[name, value]] : [];
  }));
}

export function serviceError(response: LifecycleResponse, limits: OperationExecutorLimits, selectors: ServiceDiagnostics): Readonly<Record<string, unknown>> {
  const fields = errorFields(response, limits.json_max_depth, selectors);
  const text = bodyText(response);
  const retryAfter = header(response, http.headers.retry_after);
  const ids = requestIds(response, selectors);
  return { http_status: response.status, ...fields, ...(text ? { error_text: text } : {}), ...(Object.keys(ids).length === 0 ? {} : { request_ids: ids }), ...(retryAfter === undefined ? {} : { retry_after: retryAfter }) };
}

export function unmatchedResponse(response: LifecycleResponse, limits: OperationExecutorLimits, selectors: ServiceDiagnostics): OperationExecutorError {
  if (!errorStatus(response.status)) return new OperationExecutorError(responsesConfig.codes.refusals.response_contract_violation, { actual_http_status: response.status, diagnostic: statusDiagnostic(response.status) });
  return new OperationExecutorError(codes.api_error_response, serviceError(response, limits, selectors));
}
