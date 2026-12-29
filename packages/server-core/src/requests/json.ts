import { isJsonScalar, isPlainJsonArray, isPlainJsonObject, readOwnDataValue } from "../contracts/index.js";
import { MEMBER_SEPARATOR, RESERVED_MEMBER_NAMES } from "../shared/addresses.js";
import { requestsConfig } from "./config.js";
import { RequestCompositionError } from "./types.js";

const errors = requestsConfig.errors;

export function dataKeys(value: object): readonly string[] {
  const keys = Reflect.ownKeys(value);
  if (keys.some((key) => typeof key !== "string" || !Object.getOwnPropertyDescriptor(value, key)?.enumerable || !("value" in Object.getOwnPropertyDescriptor(value, key)!))) {
    throw new RequestCompositionError(errors.json_invalid);
  }
  return keys as string[];
}

export function validateJsonValue(value: unknown, maxDepth: number): void {
  const seen = new Set<object>();
  function inspect(member: unknown, currentDepth: number): void {
    if (currentDepth > maxDepth) throw new RequestCompositionError(errors.value_limit);
    if (isJsonScalar(member)) return;
    if (typeof member !== "object" || member === null || seen.has(member)) throw new RequestCompositionError(errors.json_invalid);
    seen.add(member);
    if (isPlainJsonArray(member)) {
      for (const entry of member) inspect(entry, currentDepth + 1);
    } else if (isPlainJsonObject(member)) {
      for (const key of dataKeys(member)) inspect(readOwnDataValue(member, key).value, currentDepth + 1);
    } else throw new RequestCompositionError(errors.json_invalid);
    seen.delete(member);
  }
  inspect(value, 1);
}

export function place(target: Record<string, unknown>, name: string, value: unknown): boolean {
  const parts = name.split(MEMBER_SEPARATOR);
  if (parts.some((part) => !part || RESERVED_MEMBER_NAMES.has(part))) return false;
  let current = target;
  for (const part of parts.slice(0, -1)) {
    const found = readOwnDataValue(current, part);
    if (found.present) {
      if (!isPlainJsonObject(found.value)) return false;
      current = found.value;
    } else {
      const child = Object.create(null) as Record<string, unknown>;
      current[part] = child;
      current = child;
    }
  }
  const leaf = parts.at(-1)!;
  if (readOwnDataValue(current, leaf).present) return false;
  current[leaf] = value;
  return true;
}

export function scalarText(value: unknown): string {
  return typeof value === "string" ? value : typeof value === "boolean" || typeof value === "number" ? String(value) : JSON.stringify(value);
}
