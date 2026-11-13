import { createHash } from "node:crypto";
import { GatewayError } from "./errors.js";
import type { JsonObject, JsonValue } from "./types.js";

export function isObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export function assertJson(value: unknown, maxBytes: number, maxDepth: number, kind: string): asserts value is JsonValue {
  let lowerBound = 0;
  const ancestors = new Set<object>();

  function visit(member: unknown, depth: number): void {
    if (depth > maxDepth) throw new GatewayError(`${kind}_too_deep`, "JSON nesting exceeds the configured limit.");
    if (member === null || typeof member === "boolean") {
      lowerBound += member === null ? 4 : member ? 4 : 5;
    } else if (typeof member === "string") {
      lowerBound += Buffer.byteLength(member, "utf8") + 2;
    } else if (typeof member === "number" && Number.isFinite(member)) {
      lowerBound += String(member).length;
    } else if (typeof member === "object" && (Array.isArray(member) || isObject(member))) {
      if (ancestors.has(member)) throw new GatewayError(`${kind}_invalid`, "Cyclic objects are not JSON values.");
      if (Object.getOwnPropertySymbols(member).length > 0) {
        throw new GatewayError(`${kind}_invalid`, "Only JSON-compatible properties are accepted.");
      }
      ancestors.add(member);
      lowerBound += 2;
      const descriptors = Object.getOwnPropertyDescriptors(member);
      if (Array.isArray(member)) {
        if (Object.getPrototypeOf(member) !== Array.prototype || Object.keys(member).length !== member.length || Object.keys(descriptors).length !== member.length + 1) {
          throw new GatewayError(`${kind}_invalid`, "Sparse arrays and custom array properties are not accepted.");
        }
        for (let index = 0; index < member.length; index += 1) {
          const descriptor = descriptors[String(index)];
          if (!descriptor || !("value" in descriptor)) {
            throw new GatewayError(`${kind}_invalid`, "JSON values cannot contain accessors.");
          }
          if (index > 0) lowerBound += 1;
          visit(descriptor.value, depth + 1);
        }
      } else {
        let index = 0;
        for (const [key, descriptor] of Object.entries(descriptors)) {
          if (!descriptor.enumerable || !("value" in descriptor)) {
            throw new GatewayError(`${kind}_invalid`, "JSON objects must contain ordinary enumerable properties.");
          }
          lowerBound += Buffer.byteLength(key, "utf8") + 3 + (index > 0 ? 1 : 0);
          visit(descriptor.value, depth + 1);
          index += 1;
        }
      }
      ancestors.delete(member);
    } else {
      throw new GatewayError(`${kind}_invalid`, "Only finite, plain JSON values are accepted.");
    }
    if (lowerBound > maxBytes) throw new GatewayError(`${kind}_too_large`, "JSON content exceeds the configured byte limit.");
  }

  visit(value, 0);
  if (Buffer.byteLength(JSON.stringify(value), "utf8") > maxBytes) {
    throw new GatewayError(`${kind}_too_large`, "JSON content exceeds the configured byte limit.");
  }
}

export function canonicalJson(value: JsonValue): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key]!)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export function digestJson(value: JsonValue): string {
  return createHash("sha256").update(canonicalJson(value), "utf8").digest("hex");
}

export function jsonObject(value: unknown, maxBytes: number, maxDepth: number, kind: string): JsonObject {
  assertJson(value, maxBytes, maxDepth, kind);
  if (!isObject(value)) throw new GatewayError(`${kind}_invalid`, "A JSON object is required.");
  return value as JsonObject;
}
