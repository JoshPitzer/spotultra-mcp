import { pattern, type JsonValue } from "@spotultra/server-core";
import { tablesConfig } from "./config.js";

const integer = pattern(tablesConfig.integer);

export function exactJson(text: string): JsonValue {
  return JSON.parse(text, (_name, value: JsonValue, context?: { readonly source?: string }) => {
    const source = context?.source;
    return typeof value === "number" && !Number.isSafeInteger(value) && source !== undefined && integer.test(source) ? source : value;
  }) as JsonValue;
}
