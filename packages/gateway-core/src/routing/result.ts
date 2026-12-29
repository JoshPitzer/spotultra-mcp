import { contractsConfig } from "../contracts/config.js";
import { canonicalJson, compactJson, isObject, parsed } from "../contracts/json.js";
import type { CallReply, JsonObject, JsonValue } from "../contracts/types.js";
import { withTables } from "./tables.js";
const { result_members: members, text_type: textType } = contractsConfig.replies;

export function textOf(item: JsonValue | undefined): string | undefined {
  if (!isObject(item) || item[members.type] !== textType) return undefined;
  const text = item[members.text];
  return typeof text === "string" ? text : undefined;
}

export function textBlock(text: string): JsonObject {
  return { [members.type]: textType, [members.text]: text };
}

export function contentOf(result: JsonObject): JsonValue[] {
  const content = result[members.content];
  return Array.isArray(content) ? content : [];
}

export function structuredOf(result: JsonObject): JsonObject | undefined {
  const structured = result[members.structured_content];
  return isObject(structured) ? structured as JsonObject : undefined;
}

export function failed(result: JsonObject): boolean {
  return result[members.is_error] === true;
}

function restates(content: readonly JsonValue[], structured: JsonObject): boolean {
  const expected = canonicalJson(structured);
  return content.some((item) => {
    const text = textOf(item);
    const value = text === undefined ? undefined : parsed(text);
    return value !== undefined && canonicalJson(value) === expected;
  });
}

function compacted(item: JsonValue, tables: readonly string[]): JsonValue {
  const text = textOf(item);
  return text === undefined ? item : { ...item as JsonObject, ...textBlock(withTables(compactJson(text), tables)) };
}

export function callReply(result: JsonObject, tables: readonly string[]): CallReply {
  const content = contentOf(result);
  const structured = structuredOf(result);
  const rendered = structured !== undefined && !restates(content, structured) ? [textBlock(JSON.stringify(structured))] : [];
  return { isError: failed(result), content: [...content, ...rendered].map((item) => compacted(item, tables)) };
}
