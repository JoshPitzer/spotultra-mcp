import type { NormalizedProjectionRequest, ProjectionLimits, ProjectionRequest } from "./types.js";
import { isNonblankString, utf8Bytes } from "../contracts/index.js";
import { ownEnumerableDataKeys, readRequestValue } from "./primitives.js";
import { isPlainJsonArray, isPlainJsonObject } from "../contracts/index.js";

const REQUEST_SHAPE: Readonly<Record<keyof ProjectionRequest, true>> = { select: true, maxItems: true, maxBytes: true };

export const REQUEST_KEYS: ReadonlySet<string> = new Set(Object.keys(REQUEST_SHAPE));

export function normalizeProjectionRequest(request: unknown, limits: ProjectionLimits, stored = false): NormalizedProjectionRequest | null {
  try {
    if (!isPlainJsonObject(request)) {
      return null;
    }
    const fields = Object.create(null) as { [K in keyof ProjectionRequest]?: unknown };
    for (const key of ownEnumerableDataKeys(request)) {
      if (!REQUEST_KEYS.has(key)) {
        return null;
      }
      (fields as Record<string, unknown>)[key] = readRequestValue(request, key).value;
    }

    const selectRaw = fields.select;
    if (!("select" in fields) || !isPlainJsonArray(selectRaw, limits.maxSelectPaths)) {
      return null;
    }
    const select: string[] = [];
    const seen = new Set<string>();
    for (const entry of selectRaw) {
      if (typeof entry !== "string") {
        return null;
      }

      if (entry.length > limits.maxPathBytes) {
        return null;
      }
      if (!isNonblankString(entry) || utf8Bytes(entry) > limits.maxPathBytes) {
        return null;
      }
      if (seen.has(entry)) {
        return null;
      }
      seen.add(entry);
      select.push(entry);
    }

    let maxItems = limits.defaultMaxItems;
    if ("maxItems" in fields) {
      const maxItemsRaw = fields.maxItems;
      if (
        typeof maxItemsRaw !== "number" ||
        !Number.isInteger(maxItemsRaw) ||
        maxItemsRaw < limits.minMaxItems ||
        maxItemsRaw > (stored ? limits.storedMaxItems : limits.maxMaxItems)
      ) {
        return null;
      }
      maxItems = maxItemsRaw;
    }

    let maxBytes = limits.defaultMaxBytes;
    if ("maxBytes" in fields) {
      const maxBytesRaw = fields.maxBytes;
      if (
        typeof maxBytesRaw !== "number" ||
        !Number.isInteger(maxBytesRaw) ||
        maxBytesRaw < limits.minMaxBytes ||
        maxBytesRaw > (stored ? limits.storedMaxBytes : limits.maxMaxBytes)
      ) {
        return null;
      }
      maxBytes = maxBytesRaw;
    }

    return { select: Object.freeze(select), maxItems, maxBytes };
  } catch {
    return null;
  }
}
