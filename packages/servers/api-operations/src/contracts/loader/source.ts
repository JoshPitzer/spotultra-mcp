import { fail } from "../validation/errors.js";
import { isPlainJsonArray, isPlainJsonObject, ownKeys, readOwnDataValue } from "../validation/json.js";
import { bounds } from "../validation/options.js";

export function freezeSourceDocument(input: Record<string, unknown>): Readonly<Record<string, unknown>> {
  let nodes = 0;
  function copy(value: unknown, depth: number): unknown {
    nodes += 1;
    if (depth > bounds().maxSourceDepth || nodes > bounds().maxSourceNodes) fail();
    if (value === null || typeof value === "string" || typeof value === "boolean" || typeof value === "number" && Number.isFinite(value)) return value;
    if (Array.isArray(value)) {
      if (!isPlainJsonArray(value, bounds().maxArrayLength)) fail();
      return Object.freeze(value.map((member) => copy(member, depth + 1)));
    }
    if (!isPlainJsonObject(value)) fail();
    const object: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    for (const key of ownKeys(value)) object[key] = copy(readOwnDataValue(value, key).value, depth + 1);
    return Object.freeze(object);
  }
  return copy(input, 0) as Readonly<Record<string, unknown>>;
}
