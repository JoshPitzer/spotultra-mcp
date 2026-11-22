import { isPlainJsonArray, isPlainJsonObject, readOwnDataValue } from "../contracts/index.js";
import { shared } from "../shared/config.js";
import { MEMBER_SEPARATOR, RESERVED_MEMBER_NAMES } from "../shared/addresses.js";
import { requestsConfig } from "./config.js";
import { RequestCompositionError, type RequestLimits } from "./types.js";

const errors = requestsConfig.errors;
const textEncoding = shared.text.encoding as BufferEncoding;

export function dataKeys(value: object): readonly string[] {
  const keys = Reflect.ownKeys(value);
  if (keys.some((key) => typeof key !== "string" || !Object.getOwnPropertyDescriptor(value, key)?.enumerable || !("value" in Object.getOwnPropertyDescriptor(value, key)!))) {
    throw new RequestCompositionError(errors.json_invalid);
  }
  return keys as string[];
}

export function measure(value: unknown, limits: RequestLimits): { bytes: number; nodes: number; depth: number } {
  const seen = new Set<object>();
  let nodes = 0;
  let depth = 0;
  function inspect(member: unknown, currentDepth: number): void {
    nodes += 1;
    depth = Math.max(depth, currentDepth);
    if (nodes > limits.max_value_nodes || depth > limits.max_value_depth) throw new RequestCompositionError(errors.value_limit);
    if (member === null || typeof member === "string" || typeof member === "boolean" || (typeof member === "number" && Number.isFinite(member))) return;
    if (typeof member !== "object" || seen.has(member)) throw new RequestCompositionError(errors.json_invalid);
    seen.add(member);
    if (isPlainJsonArray(member, limits.max_value_nodes)) {
      for (const entry of member) inspect(entry, currentDepth + 1);
    } else if (isPlainJsonObject(member)) {
      for (const key of dataKeys(member)) inspect(readOwnDataValue(member, key).value, currentDepth + 1);
    } else throw new RequestCompositionError(errors.json_invalid);
    seen.delete(member);
  }
  inspect(value, 1);
  return { bytes: Buffer.byteLength(JSON.stringify(value), textEncoding), nodes, depth };
}

export function dotted(value: unknown, name: string): { present: boolean; value: unknown } {
  if (!isPlainJsonObject(value)) return { present: false, value: undefined };
  const exact = readOwnDataValue(value, name);
  if (exact.present || !name.includes(MEMBER_SEPARATOR)) return exact;
  let current: unknown = value;
  for (const segment of name.split(MEMBER_SEPARATOR)) {
    if (!isPlainJsonObject(current)) return { present: false, value: undefined };
    const found = readOwnDataValue(current, segment);
    if (!found.present) return found;
    current = found.value;
  }
  return { present: true, value: current };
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
