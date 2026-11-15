import { setTimeout as sleep } from "node:timers/promises";
import { isObject } from "../shared/json.js";
import { pattern } from "../shared/pattern.js";
import { MEMBER_SEPARATOR, RESERVED_MEMBER_NAMES, RESPONSE_PREFIX } from "../shared/addresses.js";
import { shared } from "../shared/config.js";
import { lifecycleConfig } from "./config.js";
import type { FailedRequest, LifecycleLimits, LifecycleServices, LifecycleResponse, LifecycleRequest } from "./types.js";

const { errors, patterns, timing, url } = lifecycleConfig;
const controlCharacters = pattern(shared.patterns.control_characters);
const retryAfterSeconds = pattern(patterns.retry_after_seconds);
const unsafeUrlCharacters = pattern(shared.patterns.unsafe_url_characters);
const incompletePercentEscape = pattern(patterns.incomplete_percent_escape);
const absoluteUrl = pattern(patterns.absolute_url);
const httpsUrl = pattern(patterns.https_url);
const authorityEnd = pattern(patterns.authority_end);
const authority = pattern(patterns.authority);
const queryOrFragment = pattern(patterns.query_or_fragment);
const unsafePathSegment = pattern(patterns.unsafe_path_segment);

export class LifecycleError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = LifecycleError.name;
  }
}

export function failureCode(error: unknown): FailedRequest {
  const code: unknown = error instanceof Error && "code" in error ? error.code : undefined;
  return typeof code === "string" ? { code } : {};
}

export function own(value: unknown, key: string): { readonly present: boolean; readonly value?: unknown } {
  if (!isObject(value)) return { present: false };
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  return descriptor !== undefined && "value" in descriptor ? { present: true, value: descriptor.value } : { present: false };
}

export function boundedText(value: unknown, maximum: number): value is string {
  return typeof value === "string" && !!value && value.trim() === value && !controlCharacters.test(value) && Buffer.byteLength(value) <= maximum;
}

function unprefixed(path: string): string {
  return path.startsWith(RESPONSE_PREFIX) ? path.slice(RESPONSE_PREFIX.length) : path;
}

export function readPath(value: unknown, path: string): { readonly present: boolean; readonly value?: unknown } {
  let current: unknown = value;
  const clean = unprefixed(path);
  if (!clean) return { present: true, value };
  if (!RESERVED_MEMBER_NAMES.has(clean)) {
    const whole = own(value, clean);
    if (whole.present) return whole;
  }
  for (const segment of clean.split(MEMBER_SEPARATOR)) {
    if (!segment || RESERVED_MEMBER_NAMES.has(segment)) return { present: false };
    const member = own(current, segment);
    if (!member.present) return member;
    current = member.value;
  }
  return { present: true, value: current };
}

export function deletePath(value: Record<string, unknown>, path: string): void {
  const clean = unprefixed(path);
  if (!clean || RESERVED_MEMBER_NAMES.has(clean)) return;
  if (own(value, clean).present) { Reflect.deleteProperty(value, clean); return; }
  const parts = clean.split(MEMBER_SEPARATOR);
  const leaf = parts.pop()!;
  const parent = readPath(value, parts.join(MEMBER_SEPARATOR));
  if (parent.present && isObject(parent.value) && !RESERVED_MEMBER_NAMES.has(leaf)) Reflect.deleteProperty(parent.value, leaf);
}

export function setPath(value: Record<string, unknown>, path: string, member: unknown): boolean {
  const parts = path.split(MEMBER_SEPARATOR);
  if (parts.some((part) => !part || RESERVED_MEMBER_NAMES.has(part))) return false;
  let current = value;
  for (const [index, part] of parts.entries()) {
    if (index === parts.length - 1) {
      Object.defineProperty(current, part, { value: member, enumerable: true, writable: true, configurable: true });
      return true;
    }
    const found = own(current, part);
    if (found.present && !isObject(found.value)) return false;
    if (!found.present) Object.defineProperty(current, part, { value: Object.create(null), enumerable: true, writable: true, configurable: true });
    current = own(current, part).value as Record<string, unknown>;
  }
  return false;
}

export function header(response: LifecycleResponse, name: string): string | undefined {
  const selected = Object.entries(response.headers).find(([key]) => key.toLowerCase() === name.toLowerCase());
  return selected?.[1];
}

export function withBody(request: LifecycleRequest, body: string): LifecycleRequest {
  const lengthHeader = shared.http.headers.content_length;
  const headers = Object.fromEntries(Object.entries(request.headers).filter(([name]) => name.toLowerCase() !== lengthHeader));
  headers[lengthHeader] = String(Buffer.byteLength(body));
  return { ...request, headers, body };
}

export function active(signal?: AbortSignal): void {
  if (signal?.aborted) throw new LifecycleError(errors.operation_aborted);
}

export function deadlineSignal(signal: AbortSignal | undefined, remaining: number): AbortSignal {
  active(signal);
  if (!Number.isFinite(remaining) || remaining <= 0) throw new LifecycleError(errors.lifecycle_deadline_exceeded);
  const deadline = AbortSignal.timeout(Math.ceil(remaining));
  return signal === undefined ? deadline : AbortSignal.any([signal, deadline]);
}

export function clock(services: LifecycleServices): () => number {
  const source = services.now ?? (() => performance.now());
  return () => {
    const value = source();
    if (!Number.isFinite(value) || value < 0) throw new LifecycleError(errors.invalid_lifecycle_clock);
    return value;
  };
}

export async function pause(milliseconds: number, services: LifecycleServices): Promise<void> {
  active(services.signal);
  if (services.sleep !== undefined) await services.sleep(milliseconds, services.signal);
  else {
    try { await sleep(milliseconds, undefined, services.signal === undefined ? {} : { signal: services.signal }); }
    catch { throw new LifecycleError(errors.operation_aborted); }
  }
  active(services.signal);
}

export function statedWait(response: LifecycleResponse, limits: LifecycleLimits, name: string): number {
  const text = header(response, name);
  const stated = text !== undefined && retryAfterSeconds.test(text) ? Number(text) * timing.milliseconds_per_second : limits.default_delay_ms;
  return Number.isSafeInteger(stated) ? Math.max(limits.min_delay_ms, stated) : limits.default_delay_ms;
}

export function throttleWait(response: LifecycleResponse, limits: LifecycleLimits, name: string, remaining: number): number | undefined {
  if (response.status !== timing.throttled_status) return undefined;
  const wait = statedWait(response, limits, name);
  return wait <= Math.min(limits.max_throttle_wait_ms ?? 0, remaining) ? wait : undefined;
}

export function delay(response: LifecycleResponse, limits: LifecycleLimits, name: string): number {
  const text = header(response, name);
  if (text === undefined || !retryAfterSeconds.test(text)) return limits.default_delay_ms;
  const milliseconds = Number(text) * timing.milliseconds_per_second;
  if (!Number.isSafeInteger(milliseconds)) return limits.default_delay_ms;
  return Math.min(limits.max_delay_ms, Math.max(limits.min_delay_ms, milliseconds));
}

export function bytes(value: unknown): number {
  const encoded = JSON.stringify(value);
  if (encoded === undefined) throw new LifecycleError(errors.invalid_lifecycle_json);
  return Buffer.byteLength(encoded);
}

export function sameJson(left: unknown, right: unknown): boolean {
  if (left === null || right === null || typeof left !== "object" || typeof right !== "object") return left === right;
  if (Array.isArray(left) || Array.isArray(right)) return Array.isArray(left) && Array.isArray(right) && left.length === right.length && left.every((item, index) => sameJson(item, right[index]));
  if (!isObject(left) || !isObject(right)) return false;
  const a = Object.keys(left).sort();
  const b = Object.keys(right).sort();
  return a.length === b.length && a.every((key, index) => key === b[index] && sameJson(own(left, key).value, own(right, key).value));
}

export function cleanHttps(value: string, maxBytes: number, base?: string): URL {
  const unsafe = (): LifecycleError => new LifecycleError(errors.unsafe_lifecycle_url);
  if (!value || value.trim() !== value || Buffer.byteLength(value) > maxBytes || unsafeUrlCharacters.test(value) || incompletePercentEscape.test(value)) throw unsafe();
  const absolute = absoluteUrl.test(value);
  if (absolute && !httpsUrl.test(value)) throw unsafe();
  if (!absolute && (base === undefined || !value.startsWith(shared.paths.separator) || value.startsWith(shared.paths.network_prefix))) throw unsafe();
  const afterScheme = absolute ? value.slice(value.indexOf(url.authority_marker) + url.authority_marker.length) : "";
  const host = absolute ? afterScheme.split(authorityEnd)[0] ?? "" : "";
  if (absolute && host.includes(url.port_separator)) throw unsafe();
  const rawPath = absolute ? afterScheme.replace(authority, "") : value;
  for (const segment of rawPath.split(queryOrFragment)[0]?.split(shared.paths.separator) ?? []) {
    let decoded: string;
    try { decoded = decodeURIComponent(segment); } catch { throw unsafe(); }
    if (decoded === shared.paths.current_segment || decoded === shared.paths.parent_segment || unsafePathSegment.test(decoded)) throw unsafe();
  }
  let result: URL;
  try { result = new URL(value, base); } catch { throw unsafe(); }
  if (result.protocol !== shared.http.scheme || result.username || result.password || result.hash || result.port) throw unsafe();
  return result;
}
