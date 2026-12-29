import { contractsConfig } from "../contracts/config.js";
import { canonicalJson, isObject, parsed } from "../contracts/json.js";
import type { JsonObject, JsonValue } from "../contracts/types.js";

const { columns, rows } = contractsConfig.replies.table;

function entriesOf(list: unknown): readonly JsonObject[] | undefined {
  const entries: readonly unknown[] = Array.isArray(list) ? list : [];
  return entries.length > 0 && entries.every(isObject) ? entries as readonly JsonObject[] : undefined;
}

function tableOf(entries: readonly JsonObject[]): JsonObject | undefined {
  const fields = [...new Set(entries.flatMap(Object.keys))];
  const complete = fields.filter((field) => entries.every((entry) => Object.hasOwn(entry, field)));
  const ambiguous = fields.some((field) => !complete.includes(field) && entries.some((entry) => entry[field] === null));
  if (ambiguous || fields.includes(columns) || fields.includes(rows)) return undefined;
  const first = entries[0]!;
  const shared = complete.filter((field) => entries.every((entry) => canonicalJson(entry[field]!) === canonicalJson(first[field]!)));
  const varying = fields.filter((field) => !shared.includes(field));
  return { ...Object.fromEntries(shared.map((field) => [field, first[field]!])), [columns]: varying, [rows]: entries.map((entry) => varying.map((field) => entry[field] ?? null)) };
}

function shortest(list: JsonValue): JsonValue {
  const entries = entriesOf(list);
  const table = entries === undefined ? undefined : tableOf(entries);
  return table !== undefined && JSON.stringify(table).length < JSON.stringify(list).length ? table : list;
}

export function withTables(text: string, lists: readonly string[]): string {
  const value = lists.length === 0 ? undefined : parsed(text);
  if (!isObject(value) || JSON.stringify(value) !== text) return text;
  return JSON.stringify(Object.fromEntries(Object.entries(value).map(([name, member]) => [name, lists.includes(name) ? shortest(member as JsonValue) : member])));
}
