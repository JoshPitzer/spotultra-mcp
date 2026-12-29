import { contractsConfig } from "../contracts/config.js";
import { canonicalJson, isObject, parsed } from "../contracts/json.js";
import type { JsonObject } from "../contracts/types.js";

const { columns, rows, min_rows: minRows } = contractsConfig.replies.table;

function uniform(list: unknown): list is JsonObject[] {
  if (!Array.isArray(list) || list.length < minRows) return false;
  const entries: readonly unknown[] = list;
  if (!entries.every(isObject)) return false;
  const fields = Object.keys(entries[0]!);
  return !fields.includes(columns) && !fields.includes(rows) && entries.every((entry) => Object.keys(entry).length === fields.length && fields.every((field) => Object.hasOwn(entry, field)));
}

function tableOf(entries: readonly JsonObject[]): JsonObject {
  const first = entries[0]!;
  const fields = Object.keys(first);
  const shared = fields.filter((field) => entries.every((entry) => canonicalJson(entry[field]!) === canonicalJson(first[field]!)));
  const varying = fields.filter((field) => !shared.includes(field));
  return { ...Object.fromEntries(shared.map((field) => [field, first[field]!])), [columns]: varying, [rows]: entries.map((entry) => varying.map((field) => entry[field]!)) };
}

export function withTables(text: string, lists: readonly string[]): string {
  const value = lists.length === 0 ? undefined : parsed(text);
  if (!isObject(value) || JSON.stringify(value) !== text) return text;
  return JSON.stringify(Object.fromEntries(Object.entries(value).map(([name, member]) => [name, lists.includes(name) && uniform(member) ? tableOf(member) : member])));
}
