import { contractsConfig } from "../contracts/config.js";
import { canonicalJson, isObject, parsed } from "../contracts/json.js";
import type { JsonObject, JsonValue } from "../contracts/types.js";

const { columns, keyed, rows } = contractsConfig.replies.table;

function entriesOf(list: unknown): readonly JsonObject[] | undefined {
  const entries: readonly unknown[] = Array.isArray(list) ? list : [];
  return entries.length > 0 && entries.every(isObject) ? entries as readonly JsonObject[] : undefined;
}

function keyedCells(cells: readonly JsonValue[]): { readonly cells: readonly JsonValue[]; readonly values: JsonObject } | undefined {
  if (cells.some((cell) => cell !== null && typeof cell !== "object")) return undefined;
  const keys = new Map<string, number>();
  const values: Record<string, JsonValue> = {};
  const referred = cells.map((cell) => {
    if (cell === null) return null;
    const identity = canonicalJson(cell);
    const key = keys.get(identity) ?? keys.size + 1;
    keys.set(identity, key);
    values[String(key)] ??= cell;
    return key;
  });
  return JSON.stringify([values, referred]).length < JSON.stringify(cells).length ? { cells: referred, values } : undefined;
}

function tableOf(entries: readonly JsonObject[]): JsonObject | undefined {
  const fields = [...new Set(entries.flatMap(Object.keys))];
  const complete = fields.filter((field) => entries.every((entry) => Object.hasOwn(entry, field)));
  const ambiguous = fields.some((field) => !complete.includes(field) && entries.some((entry) => entry[field] === null));
  if (ambiguous || [columns, keyed, rows].some((name) => fields.includes(name))) return undefined;
  const first = entries[0]!;
  const shared = complete.filter((field) => entries.every((entry) => canonicalJson(entry[field]!) === canonicalJson(first[field]!)));
  const varying = fields.filter((field) => !shared.includes(field));
  const cells = varying.map((field) => entries.map((entry) => entry[field] ?? null));
  const referred = cells.map(keyedCells);
  const values = varying.flatMap((field, index) => { const found = referred[index]; return found === undefined ? [] : [[field, found.values] as const]; });
  return {
    ...Object.fromEntries(shared.map((field) => [field, first[field]!])), [columns]: varying,
    ...(values.length === 0 ? {} : { [keyed]: Object.fromEntries(values) }),
    [rows]: entries.map((_entry, row) => varying.map((_field, index) => (referred[index]?.cells ?? cells[index]!)[row]!)),
  };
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
