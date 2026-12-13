import { canonicalJson, isObject, parsed } from "../contracts/json.js";
import type { CallReply, JsonObject, JsonValue } from "../contracts/types.js";
import { routingConfig } from "./config.js";

const { text_content_type: textType } = routingConfig.gateway;

function restates(content: readonly JsonValue[], structured: JsonObject): boolean {
  const item = content.length === 1 ? content[0] : undefined;
  if (!isObject(item)) return false;
  const { type, text, ...others } = item;
  if (Object.keys(others).length !== 0 || type !== textType || typeof text !== "string") return false;
  const value = parsed(text);
  return value !== undefined && canonicalJson(value) === canonicalJson(structured);
}

export function textBlock(text: string): JsonObject {
  return { type: textType, text };
}

export function callReply(result: JsonObject): CallReply {
  const content = Array.isArray(result.content) ? result.content : [];
  const structured = result.structuredContent;
  const rendered = isObject(structured) && !restates(content, structured as JsonObject) ? [textBlock(JSON.stringify(structured))] : [];
  return { isError: result.isError === true, content: [...content, ...rendered] };
}
