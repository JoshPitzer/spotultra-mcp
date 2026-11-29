import { createHash, type BinaryToTextEncoding } from "node:crypto";
import { contractsConfig } from "./config.js";
import { GatewayError } from "./errors.js";
import type { JsonObject, JsonValue } from "./types.js";

const { code_suffixes: suffixes, messages, digest, encoding: configuredEncoding, canonical } = contractsConfig.json;
const digestEncoding = digest.encoding as BinaryToTextEncoding;
const encoding = configuredEncoding as BufferEncoding;
const quoteBytes = Buffer.byteLength(JSON.stringify(""), encoding);
const separatorBytes = Buffer.byteLength(canonical.item_separator, encoding);
const keySeparatorBytes = Buffer.byteLength(canonical.key_separator, encoding);
const arrayBytes = Buffer.byteLength(canonical.array.open + canonical.array.close, encoding);
const objectBytes = Buffer.byteLength(canonical.object.open + canonical.object.close, encoding);

export function isObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export function assertJson(value: unknown, maxBytes: number | undefined, maxDepth: number, kind: string): asserts value is JsonValue {
  let lowerBound = 0;
  const ancestors = new Set<object>();

  function visit(member: unknown, depth: number): void {
    if (depth > maxDepth) throw new GatewayError(`${kind}${suffixes.too_deep}`, messages.too_deep);
    if (member === null || typeof member === "boolean") {
      lowerBound += String(member).length;
    } else if (typeof member === "string") {
      lowerBound += Buffer.byteLength(member, encoding) + quoteBytes;
    } else if (typeof member === "number" && Number.isFinite(member)) {
      lowerBound += String(member).length;
    } else if (typeof member === "object" && (Array.isArray(member) || isObject(member))) {
      if (ancestors.has(member)) throw new GatewayError(`${kind}${suffixes.invalid}`, messages.cyclic);
      if (Object.getOwnPropertySymbols(member).length > 0) {
        throw new GatewayError(`${kind}${suffixes.invalid}`, messages.symbol_properties);
      }
      ancestors.add(member);
      lowerBound += Array.isArray(member) ? arrayBytes : objectBytes;
      const descriptors = Object.getOwnPropertyDescriptors(member);
      if (Array.isArray(member)) {
        if (Object.getPrototypeOf(member) !== Array.prototype || Object.keys(member).length !== member.length || Object.keys(descriptors).length !== member.length + 1) {
          throw new GatewayError(`${kind}${suffixes.invalid}`, messages.array_shape);
        }
        for (let index = 0; index < member.length; index += 1) {
          const descriptor = descriptors[String(index)];
          if (!descriptor || !("value" in descriptor)) {
            throw new GatewayError(`${kind}${suffixes.invalid}`, messages.accessors);
          }
          if (index > 0) lowerBound += separatorBytes;
          visit(descriptor.value, depth + 1);
        }
      } else {
        let index = 0;
        for (const [key, descriptor] of Object.entries(descriptors)) {
          if (!descriptor.enumerable || !("value" in descriptor)) {
            throw new GatewayError(`${kind}${suffixes.invalid}`, messages.object_properties);
          }
          lowerBound += Buffer.byteLength(key, encoding) + quoteBytes + keySeparatorBytes + (index > 0 ? separatorBytes : 0);
          visit(descriptor.value, depth + 1);
          index += 1;
        }
      }
      ancestors.delete(member);
    } else {
      throw new GatewayError(`${kind}${suffixes.invalid}`, messages.value);
    }
    if (maxBytes !== undefined && lowerBound > maxBytes) throw new GatewayError(`${kind}${suffixes.too_large}`, messages.too_large);
  }

  visit(value, 0);
  if (maxBytes !== undefined && Buffer.byteLength(JSON.stringify(value), encoding) > maxBytes) {
    throw new GatewayError(`${kind}${suffixes.too_large}`, messages.too_large);
  }
}

export function canonicalJson(value: JsonValue): string {
  if (Array.isArray(value)) return canonical.array.open + value.map(canonicalJson).join(canonical.item_separator) + canonical.array.close;
  if (value !== null && typeof value === "object") {
    return canonical.object.open + Object.keys(value).sort().map((key) => JSON.stringify(key) + canonical.key_separator + canonicalJson(value[key]!)).join(canonical.item_separator) + canonical.object.close;
  }
  return JSON.stringify(value);
}

export function parsed(text: string): JsonValue | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return value !== null && typeof value === "object" ? value as JsonValue : undefined;
  } catch {
    return undefined;
  }
}

export function digestJson(value: JsonValue): string {
  return createHash(digest.algorithm).update(canonicalJson(value), encoding).digest(digestEncoding);
}

export function jsonObject(value: unknown, maxBytes: number | undefined, maxDepth: number, kind: string): JsonObject {
  assertJson(value, maxBytes, maxDepth, kind);
  if (!isObject(value)) throw new GatewayError(`${kind}${suffixes.invalid}`, messages.object_required);
  return value as JsonObject;
}
