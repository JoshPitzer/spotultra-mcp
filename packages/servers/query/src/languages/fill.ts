import { isObject, type JsonObject, type JsonValue } from "@spotultra/server-core";

function reference(value: JsonObject): string | undefined {
  return Object.keys(value).length === 1 && typeof value.from === "string" ? value.from : undefined;
}

export function references(value: JsonValue): readonly string[] {
  if (Array.isArray(value)) return value.flatMap(references);
  if (!isObject(value)) return [];
  const name = reference(value);
  return name === undefined ? Object.values(value).flatMap(references) : [name];
}

function filled(value: JsonValue, values: Readonly<Record<string, string>>): JsonValue {
  if (Array.isArray(value)) return value.map((entry) => filled(entry, values));
  if (!isObject(value)) return value;
  const name = reference(value);
  return name === undefined ? fill(value, values) : values[name]!;
}

export function fill(template: JsonObject, values: Readonly<Record<string, string>>): JsonObject {
  return Object.fromEntries(Object.entries(template).map(([key, value]) => [key, filled(value, values)]));
}
