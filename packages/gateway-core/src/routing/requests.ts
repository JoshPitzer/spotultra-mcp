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
const TARGETS = named(requests.targets);
const ONE_OF: ReadonlyMap<string, readonly string[]> = new Map(Object.entries(requests.one_of).map(([mode, fields]) => [requests.modes[mode as keyof typeof requests.modes], named(fields)]));
const SCHEMA_SHA256 = new RegExp(requests.patterns.schema_sha256.source, requests.patterns.schema_sha256.flags);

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
  const mode = value[names.mode];
  if (typeof mode !== "string" || !KEYS.has(mode)) return invalid(interleave(texts.mode_parts, [MODES.join(separator)]), names.mode);
  const allowed = KEYS.get(mode)!;
  const unknown = Object.keys(value).find((key) => !allowed.includes(key));
  if (unknown !== undefined) return invalid(interleave(texts.not_accepted_parts, [unknown, mode, allowed.join(separator)]), unknown, mode);
  for (const key of IDENTIFIERS) {
    if (Object.hasOwn(value, key)) {
      const member = value[key];
      if (typeof member !== "string" || member.length === 0) return invalid(interleave(texts.non_empty_parts, [key]), key, mode);
    }
  }
  if (Object.hasOwn(value, names.query) && typeof value[names.query] !== "string") return invalid(texts.query, names.query, mode);
  if (Object.hasOwn(value, names.context)) {
    const context = value[names.context];
    if (!isObject(context) || Object.values(context).some((member) => typeof member !== "string")) return invalid(texts.context, names.context, mode);
    if (!Object.hasOwn(value, names.server_id)) return invalid(texts.context_server, names.server_id, mode);
  }
  if (Object.hasOwn(value, names.offset) && (!Number.isSafeInteger(value[names.offset]) || (value[names.offset] as number) < 0)) return invalid(texts.offset, names.offset, mode);
  if (Object.hasOwn(value, names.limit) && (!Number.isSafeInteger(value[names.limit]) || (value[names.limit] as number) <= 0 || (value[names.limit] as number) > limits.max_page_size)) return invalid(interleave(texts.limit_parts, [String(limits.max_page_size)]), names.limit, mode);
  if (mode !== requests.modes.search) {
    for (const key of TARGETS) {
      if (typeof value[key] !== "string") return invalid(interleave(texts.requires_parts, [mode, key]), key, mode);
    }
    const choices = ONE_OF.get(mode) ?? [];
    if (choices.filter((key) => Object.hasOwn(value, key)).length !== 1) return invalid(interleave(texts.one_of_parts, [mode, choices.join(separator)]), choices[0], mode);
  }
  if (Object.hasOwn(value, names.tools)) {
    const tools = value[names.tools];
    if (!Array.isArray(tools) || tools.length === 0 || tools.length > limits.max_page_size || tools.some((tool) => typeof tool !== "string" || tool.length === 0) || new Set(tools).size !== tools.length) return invalid(interleave(texts.tools_parts, [String(limits.max_page_size)]), names.tools, mode);
  }
  if (mode === requests.modes.call) {
    const digest = value[names.schema_sha256];
    if (digest !== undefined && (typeof digest !== "string" || !SCHEMA_SHA256.test(digest))) return invalid(texts.digest_form, names.schema_sha256, mode);
    if (!isObject(value[names.arguments])) return invalid(texts.call_arguments, names.arguments, mode);
  }
  return structuredClone(value) as unknown as GatewayRequest;
}
