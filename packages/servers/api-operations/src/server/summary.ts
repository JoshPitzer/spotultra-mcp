import { isObject, type JsonObject, type JsonValue } from "@spotultra/server-core";
import { serverConfig } from "./config.js";

const { compact, summary } = serverConfig.result;
const { fields, trimmed } = summary;

function kept(value: JsonValue, members: readonly string[]): JsonValue {
  if (!isObject(value)) return value;
  return Object.fromEntries(members.flatMap((member) => value[member] === undefined ? [] : [[member, value[member]!]]));
}

function summaryOf(item: JsonValue): JsonValue {
  if (!isObject(item)) return item;
  const parts = Object.entries(trimmed).flatMap(([field, members]) => item[field] === undefined ? [] : [[field, kept(item[field]!, members)]]);
  return { ...kept(item, fields) as JsonObject, ...Object.fromEntries(parts) };
}

export function summaryItems(reply: JsonObject): JsonObject {
  const items = reply[compact.items];
  return Array.isArray(items) ? { ...reply, [compact.items]: items.map(summaryOf) } : reply;
}
