import { GatewayError } from "../contracts/errors.js";
import { assertJson, isObject } from "../contracts/json.js";
import type { GatewayLimits, GatewayRequest } from "../contracts/types.js";
import { routingConfig } from "./config.js";

const { requests } = routingConfig;
const names = requests.arguments;
const texts = requests.messages;
const separator = requests.list_separator;
const named = (fields: readonly string[]): readonly string[] => fields.map((field) => names[field as keyof typeof names]);

const KEYS: ReadonlyMap<string, readonly string[]> = new Map(Object.entries(requests.modes).map(([mode, value]) => [value, named(requests.accepted[mode as keyof typeof requests.accepted])]));
const MODES = [...KEYS.keys()];
const IDENTIFIERS = named(requests.identifiers);
const REQUIRED: ReadonlyMap<string, readonly string[]> = new Map(Object.entries(requests.required).map(([mode, fields]) => [requests.modes[mode as keyof typeof requests.modes], named(fields)]));
const ANY_OF: ReadonlyMap<string, readonly string[]> = new Map(Object.entries(requests.any_of).map(([mode, fields]) => [requests.modes[mode as keyof typeof requests.modes], named(fields)]));
const SCHEMA_SHA256 = new RegExp(requests.patterns.schema_sha256.source, requests.patterns.schema_sha256.flags);

function folded(value: unknown, choices: readonly string[]): string | undefined {
  return typeof value === "string" ? choices.find((choice) => choice.toLowerCase() === value.toLowerCase()) : undefined;
}

function interleave(parts: readonly string[], values: readonly string[]): string {
  return parts.map((part, index) => index < values.length ? part + values[index] : part).join("");
}

function invalid(problem: string, field?: string, mode?: string): never {
  throw new GatewayError(requests.code, interleave(texts.invalid_request_parts, [problem]), {
    ...(field === undefined ? {} : { field }),
    ...(mode === undefined ? { modes: MODES } : { mode, accepted_fields: [...KEYS.get(mode)!] }),
  });
}

export function parseRequest(value: unknown, limits: GatewayLimits): GatewayRequest {
  assertJson(value, undefined, limits.json_max_depth, requests.json_kind);
  if (!isObject(value)) return invalid(texts.not_object);
  const mode = folded(value[names.mode], MODES);
  if (mode === undefined) return invalid(interleave(texts.mode_parts, [MODES.join(separator)]), names.mode);
  const allowed = KEYS.get(mode)!;
  const unknown = Object.keys(value).find((key) => !allowed.includes(key));
  if (unknown !== undefined) return invalid(interleave(texts.not_accepted_parts, [unknown, mode, allowed.join(separator)]), unknown, mode);
  for (const key of IDENTIFIERS) {
    if (Object.hasOwn(value, key)) {
      const member = value[key];
      if (typeof member !== "string" || member.length === 0) return invalid(interleave(texts.non_empty_parts, [key]), key, mode);
    }
  }
  for (const key of REQUIRED.get(mode) ?? []) {
    if (!Object.hasOwn(value, key)) return invalid(interleave(texts.requires_parts, [mode, key]), key, mode);
  }
  const anyOf = ANY_OF.get(mode) ?? [];
  if (anyOf.length > 0 && !anyOf.some((key) => Object.hasOwn(value, key))) return invalid(interleave(texts.any_of_parts, [mode, anyOf.join(separator)]), anyOf[0], mode);
  if (Object.hasOwn(value, names.query) && (typeof value[names.query] !== "string" || (value[names.query] as string).trim().length === 0)) return invalid(texts.query, names.query, mode);
  const detail = folded(value[names.detail_level], requests.detail_levels);
  if (Object.hasOwn(value, names.detail_level) && detail === undefined) return invalid(interleave(texts.detail_level_parts, [requests.detail_levels.join(separator)]), names.detail_level, mode);
  if (Object.hasOwn(value, names.context)) {
    const context = value[names.context];
    if (!isObject(context) || Object.values(context).some((member) => typeof member !== "string")) return invalid(texts.context, names.context, mode);
    if (mode === requests.modes.call && !Object.hasOwn(value, names.server_id)) return invalid(texts.context_server, names.server_id, mode);
  }
  if (Object.hasOwn(value, names.offset) && (!Number.isSafeInteger(value[names.offset]) || (value[names.offset] as number) < 0)) return invalid(texts.offset, names.offset, mode);
  if (Object.hasOwn(value, names.limit) && (!Number.isSafeInteger(value[names.limit]) || (value[names.limit] as number) <= 0)) return invalid(texts.limit, names.limit, mode);
  if (mode === requests.modes.call) {
    const digest = value[names.schema_sha256];
    if (digest !== undefined && (typeof digest !== "string" || !SCHEMA_SHA256.test(digest.toLowerCase()))) return invalid(texts.digest_form, names.schema_sha256, mode);
    if (!isObject(value[names.arguments])) return invalid(texts.call_arguments, names.arguments, mode);
  }
  const request: Record<string, unknown> = { ...structuredClone(value), [names.mode]: mode };
  if (detail !== undefined) request[names.detail_level] = detail;
  if (typeof request[names.schema_sha256] === "string") request[names.schema_sha256] = (request[names.schema_sha256] as string).toLowerCase();
  return request as unknown as GatewayRequest;
}
