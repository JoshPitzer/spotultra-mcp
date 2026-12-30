import { ownDataKeys, ownDataValue } from "../contracts/index.js";
import { InvalidRequest } from "./errors.js";

export function isRawJsonArray(value: unknown): value is unknown[] {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  try {
    if (!Array.isArray(value)) {
      return false;
    }
    if (Object.getPrototypeOf(value) !== Array.prototype) {
      return false;
    }
    const length = (value as unknown[]).length;
    return Number.isInteger(length) && length >= 0;
  } catch {
    return false;
  }
}

export function ownEnumerableDataKeys(obj: object): readonly string[] {
  const keys = ownDataKeys(obj);
  if (keys === undefined) throw new InvalidRequest();
  return keys;
}

export function readRequestValue(obj: object, key: string): NonNullable<ReturnType<typeof ownDataValue>> {
  const found = ownDataValue(obj, key);
  if (found === undefined) throw new InvalidRequest();
  return found;
}

export function deepFreeze<T>(value: T): T {
  if (Array.isArray(value)) {
    for (const item of value as unknown[]) {
      deepFreeze(item);
    }
    return Object.freeze(value);
  }
  if (typeof value === "object" && value !== null) {
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
    return Object.freeze(value);
  }
  return value;
}
