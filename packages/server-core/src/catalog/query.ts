import { shared } from "../shared/config.js";
import { ApiOperationsError } from "../shared/errors.js";
import { interleave } from "../shared/interleave.js";
import { isObject } from "../shared/json.js";
import { catalogConfig } from "./config.js";
import { meaningful } from "./words.js";

const { errors, search } = catalogConfig;
const { fields, object_start: objectStart, field_separator: fieldSeparator } = search.structured;
const accepted: readonly string[] = Object.values(fields);
const normalizedIntents = new WeakSet<object>();

export type StructuredQuery = Readonly<Record<string, string>>;

export type CatalogQuery = string | StructuredQuery;

function refuse(message: string): never {
  throw new ApiOperationsError(shared.codes.input_invalid, message);
}

function structured(value: Readonly<Record<string, unknown>>): StructuredQuery {
  if (normalizedIntents.has(value)) return value as StructuredQuery;
  const unknown = Object.keys(value).find((key) => !accepted.includes(key));
  if (unknown !== undefined) refuse(interleave(errors.query_unknown_field.message_parts, [unknown, accepted.join(fieldSeparator)]));
  const kept: [string, string][] = [];
  for (const name of accepted) {
    const given = value[name];
    if (given === undefined) continue;
    if (typeof given !== "string") refuse(interleave(errors.query_field_not_text.message_parts, [name]));
    const text = given.trim();
    if (meaningful(text) !== undefined) kept.push([name, text]);
  }
  const intent = Object.freeze(Object.fromEntries(kept));
  if (intent[fields.action] === undefined && intent[fields.resource] === undefined) refuse(errors.query_needs_core.message);
  normalizedIntents.add(intent);
  return intent;
}

function decoded(text: string): StructuredQuery {
  let value: unknown;
  try { value = JSON.parse(text); } catch { return refuse(errors.query_not_object.message); }
  return isObject(value) ? structured(value) : refuse(errors.query_not_object.message);
}

export function normalizedToolQuery(value: unknown): CatalogQuery {
  const query = normalizedQuery(value);
  if (query === undefined || typeof query === "string" && query.trim().length === 0) refuse(errors.query_not_text_or_object.message);
  return query;
}

export function normalizedQuery(value: unknown): CatalogQuery | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "string") return value.trim().startsWith(objectStart) ? decoded(value.trim()) : value;
  return isObject(value) ? structured(value) : refuse(errors.query_not_text_or_object.message);
}
