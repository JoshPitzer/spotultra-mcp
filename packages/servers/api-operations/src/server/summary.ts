import { isObject, type JsonObject, type JsonValue } from "@spotultra/server-core";
import { serverConfig } from "./config.js";

const { fields, trimmed } = serverConfig.result.summary;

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
  return Array.isArray(reply.items) ? { ...reply, items: reply.items.map(summaryOf) } : reply;
}
