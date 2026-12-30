import { shared } from "../../shared/config.js";
import { MEMBER_SEPARATOR } from "../../shared/addresses.js";
import { isObject } from "../../shared/json.js";
import { fail } from "./errors.js";

const ENCODING = shared.text.encoding as BufferEncoding;

export function utf8Bytes(value: string): number {
  return Buffer.byteLength(value, ENCODING);
}

export function jsonBytes(value: unknown): number {
  return utf8Bytes(JSON.stringify(value));
}

export function compareUtf8(left: string, right: string): number {
  return Buffer.compare(Buffer.from(left, ENCODING), Buffer.from(right, ENCODING));
}

export function isSuccessStatus(value: unknown): value is number {
  const range = shared.http.success_status;
  return typeof value === "number" && Number.isInteger(value) && value >= range.minimum && value <= range.maximum;
}

export function isNonblankString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

export function isPlainJsonObject(value: unknown): value is Record<string, unknown> {
  try { return isObject(value); }
  catch { return false; }
}

export function isPlainJsonArray(value: unknown, maxLength?: number): value is unknown[] {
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
    const arr = value as unknown[];
    const length = arr.length;
    if (!Number.isSafeInteger(length) || length < 0 || (maxLength !== undefined && length > maxLength)) {
      return false;
    }
    const keys = Reflect.ownKeys(arr);
    if (keys.length !== length + 1) {
      return false;
    }
    for (let index = 0; index < length; index += 1) {
      const key = keys[index];
      if (key !== String(index)) {
        return false;
      }
      const descriptor = Object.getOwnPropertyDescriptor(arr, key);
      if (descriptor === undefined || !descriptor.enumerable || !("value" in descriptor)) {
        return false;
      }
    }
  } catch {
    return false;
  }
  return true;
}

interface OwnDataValue {
  readonly present: boolean;
  readonly value: unknown;
}

export function ownDataValue(obj: object, key: string): OwnDataValue | undefined {
  let descriptor: PropertyDescriptor | undefined;
  try { descriptor = Object.getOwnPropertyDescriptor(obj, key); }
  catch { return undefined; }
  if (descriptor === undefined) return { present: false, value: undefined };
  return descriptor.enumerable && "value" in descriptor ? { present: true, value: descriptor.value } : undefined;
}

export function ownDataKeys(obj: object): readonly string[] | undefined {
  let keys: readonly (string | symbol)[];
  try { keys = Reflect.ownKeys(obj); }
  catch { return undefined; }
  const readable = (key: string | symbol): key is string => typeof key === "string" && ownDataValue(obj, key)?.present === true;
  return keys.every(readable) ? keys : undefined;
}

export function ownKeys(obj: object): readonly string[] {
  return ownDataKeys(obj) ?? fail();
}

export function readOwnDataValue(obj: object, key: string): OwnDataValue {
  return ownDataValue(obj, key) ?? fail();
}

type ResponseMemberLookup =
  | { readonly kind: "present"; readonly value: unknown }
  | { readonly kind: "absent" }
  | { readonly kind: "container_mismatch" };

const LOOKUP_ABSENT: ResponseMemberLookup = Object.freeze({ kind: "absent" as const });

const LOOKUP_CONTAINER_MISMATCH: ResponseMemberLookup = Object.freeze({
  kind: "container_mismatch" as const,
});

export function readResponseMemberValue(container: unknown, name: string): ResponseMemberLookup {
  if (!isPlainJsonObject(container)) {
    return LOOKUP_CONTAINER_MISMATCH;
  }
  const exact = readOwnDataValue(container, name);
  if (exact.present) {
    return { kind: "present", value: exact.value };
  }
  if (!name.includes(MEMBER_SEPARATOR)) {
    return LOOKUP_ABSENT;
  }
  let current: unknown = container;
  for (const segment of name.split(MEMBER_SEPARATOR)) {

    if (!isPlainJsonObject(current)) {
      return LOOKUP_CONTAINER_MISMATCH;
    }
    const step = readOwnDataValue(current, segment);
    if (!step.present) {
      return LOOKUP_ABSENT;
    }
    current = step.value;
  }
  return { kind: "present", value: current };
}

export function readMemberValue(container: unknown, name: string): OwnDataValue {
  const found = readResponseMemberValue(container, name);
  return found.kind === "present" ? { present: true, value: found.value } : { present: false, value: undefined };
}

export function requireClosedKeys(obj: object, allowed: ReadonlySet<string>): void {
  for (const key of ownKeys(obj)) {
    if (!allowed.has(key)) {
      fail();
    }
  }
}

export function requireString(obj: object, key: string): string {
  const { present, value } = readOwnDataValue(obj, key);
  if (!present || typeof value !== "string") {
    fail();
  }
  return value;
}

export function requireBoolean(obj: object, key: string): boolean {
  const { present, value } = readOwnDataValue(obj, key);
  if (!present || typeof value !== "boolean") {
    fail();
  }
  return value;
}

export function optionalString(obj: object, key: string): string | undefined {
  const { present, value } = readOwnDataValue(obj, key);
  if (!present) {
    return undefined;
  }
  if (!isNonblankString(value)) {
    fail();
  }
  return value;
}

export function optionalPositiveInteger(obj: object, key: string): number | undefined {
  const { present, value } = readOwnDataValue(obj, key);
  if (!present) {
    return undefined;
  }
  if (!isPositiveInteger(value)) {
    fail();
  }
  return value;
}

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

export function isNonnegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

export function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
}

export function isJsonScalar(value: unknown): boolean {
  return (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  );
}
