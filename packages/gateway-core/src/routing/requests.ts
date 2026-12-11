import { GatewayError } from "../contracts/errors.js";
import { assertJson, isObject } from "../contracts/json.js";
import type { GatewayLimits, GatewayRequest } from "../contracts/types.js";
import { routingConfig } from "./config.js";

const { requests } = routingConfig;
const names = requests.arguments;
const texts = requests.messages;
const separator = requests.list_separator;
const named = (fields: readonly string[]): readonly string[] => fields.map((field) => names[field as keyof typeof names]);

export type RequestKind = keyof typeof requests.accepted;

const KEYS: ReadonlyMap<string, readonly string[]> = new Map(Object.entries(requests.accepted).map(([kind, fields]) => [kind, named(fields)]));
const IDENTIFIERS = named(requests.identifiers);
const REQUIRED: ReadonlyMap<string, readonly string[]> = new Map(Object.entries(requests.required).map(([kind, fields]) => [kind, named(fields)]));
const ANY_OF: ReadonlyMap<string, readonly string[]> = new Map(Object.entries(requests.any_of).map(([kind, fields]) => [kind, named(fields)]));

function interleave(parts: readonly string[], values: readonly string[]): string {
  return parts.map((part, index) => index < values.length ? part + values[index] : part).join("");
}

export function parseRequest(value: unknown, limits: GatewayLimits, kind: RequestKind): GatewayRequest {
  const allowed = KEYS.get(kind) ?? [];
  const invalid = (problem: string, field?: string): never => {
    throw new GatewayError(requests.code, interleave(texts.invalid_request_parts, [problem]), {
      ...(field === undefined ? {} : { field }),
      accepted_fields: [...allowed],
    });
  };
  assertJson(value, undefined, limits.json_max_depth, requests.json_kind);
  if (!isObject(value)) return invalid(texts.not_object);
  const unknown = Object.keys(value).find((key) => !allowed.includes(key));
  if (unknown !== undefined) return invalid(interleave(texts.not_accepted_parts, [unknown, allowed.join(separator)]), unknown);
  for (const key of IDENTIFIERS) {
    if (Object.hasOwn(value, key)) {
      const member = value[key];
      if (typeof member !== "string" || member.length === 0) return invalid(interleave(texts.non_empty_parts, [key]), key);
    }
  }
  for (const key of REQUIRED.get(kind) ?? []) {
    if (!Object.hasOwn(value, key)) return invalid(interleave(texts.requires_parts, [key]), key);
  }
  const anyOf = ANY_OF.get(kind) ?? [];
  if (anyOf.length > 0 && !anyOf.some((key) => Object.hasOwn(value, key))) return invalid(interleave(texts.any_of_parts, [anyOf.join(separator)]), anyOf[0]);
  if (Object.hasOwn(value, names.query) && (typeof value[names.query] !== "string" || (value[names.query] as string).trim().length === 0)) return invalid(texts.query, names.query);
  if (Object.hasOwn(value, names.context)) {
    const context = value[names.context];
    if (!isObject(context) || Object.values(context).some((member) => typeof member !== "string")) return invalid(texts.context, names.context);
  }
  if (Object.hasOwn(value, names.offset) && (!Number.isSafeInteger(value[names.offset]) || (value[names.offset] as number) < 0)) return invalid(texts.offset, names.offset);
  if (Object.hasOwn(value, names.limit) && (!Number.isSafeInteger(value[names.limit]) || (value[names.limit] as number) <= 0)) return invalid(texts.limit, names.limit);
  if (Object.hasOwn(value, names.arguments) && !isObject(value[names.arguments])) return invalid(texts.arguments, names.arguments);
  return structuredClone(value) as unknown as GatewayRequest;
}
