import { isObject } from "../shared/json.js";
import { MEMBER_SEPARATOR, RESERVED_MEMBER_NAMES, RESPONSE_PREFIX } from "../shared/addresses.js";

export function own(value: unknown, key: string): { readonly present: boolean; readonly value?: unknown } {
  if (!isObject(value)) return { present: false };
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  return descriptor !== undefined && "value" in descriptor ? { present: true, value: descriptor.value } : { present: false };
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
