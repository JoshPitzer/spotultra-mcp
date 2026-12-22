import { isObject, rowsOf, valueAt, type JsonValue } from "@spotultra/server-core";
import { exactJson } from "./exact-json.js";

export function holdsBlock(content: JsonValue, path: readonly string[]): boolean {
  return rowsOf(content).some((block) => valueAt(block, path.slice(0, 1)) !== undefined);
}

export function blockTexts(content: JsonValue, path: readonly string[]): readonly string[] {
  return rowsOf(content).map((block) => valueAt(block, path)).filter((text) => typeof text === "string");
}

export function parsedText(text: string): JsonValue | undefined {
  try {
    const value = exactJson(text);
    return isObject(value) ? value : undefined;
  } catch { return undefined; }
}
