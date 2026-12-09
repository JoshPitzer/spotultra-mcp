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

export function ownEnumerableDataKeys(obj: object): string[] {
  let rawKeys: readonly (string | symbol)[];
  try {
    rawKeys = Reflect.ownKeys(obj);
  } catch {
    throw new InvalidRequest();
  }
  const keys: string[] = [];
  for (const key of rawKeys) {
    if (typeof key === "symbol") {
      throw new InvalidRequest();
    }
    let descriptor: PropertyDescriptor | undefined;
    try {
      descriptor = Object.getOwnPropertyDescriptor(obj, key);
    } catch {
      throw new InvalidRequest();
    }
    if (descriptor === undefined || !descriptor.enumerable || !("value" in descriptor)) {
      throw new InvalidRequest();
    }
    keys.push(key);
  }
  return keys;
}

export function readRequestValue(obj: object, key: string): { present: boolean; value: unknown } {
  let descriptor: PropertyDescriptor | undefined;
  try {
    descriptor = Object.getOwnPropertyDescriptor(obj, key);
  } catch {
    throw new InvalidRequest();
  }
  if (descriptor === undefined) {
    return { present: false, value: undefined };
  }
  if (!descriptor.enumerable || !("value" in descriptor)) {
    throw new InvalidRequest();
  }
  return { present: true, value: descriptor.value };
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
