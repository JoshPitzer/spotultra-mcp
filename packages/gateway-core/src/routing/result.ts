import { canonicalJson, isObject, parsed } from "../contracts/json.js";
import type { JsonObject } from "../contracts/types.js";
import { routingConfig } from "./config.js";

const { text_content_type: textType } = routingConfig.gateway;

export function withoutDuplicateText(result: JsonObject): JsonObject {
  const { content, ...rest } = result;
  const structured = result.structuredContent;
  if (!isObject(structured) || result.isError === true || !Array.isArray(content) || content.length !== 1) return result;
  const item = content[0];
  if (!isObject(item)) return result;
  const { type, text, ...others } = item;
  if (Object.keys(others).length !== 0 || type !== textType || typeof text !== "string") return result;
  const value = parsed(text);
  return value !== undefined && canonicalJson(value) === canonicalJson(structured as JsonObject) ? rest : result;
}
