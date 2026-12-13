import { compareModes, interleave, isObject, type JsonObject, type JsonValue } from "@spotultra/server-core";
import { planningConfig } from "./config.js";
import { requestInvalid } from "./request.js";
import type { ListChild } from "./types.js";

type Rows = Readonly<Record<string, JsonObject>>;
type ChildRows = ReadonlyMap<string, ReadonlyMap<string, JsonObject>>;

const { answers, errors, refs, texts, where } = planningConfig;

function isChildRow(row: JsonObject): boolean {
  return row.compare === compareModes.child_list;
}

export function childLabel(member: string, list: string): string {
  return interleave(texts.child_member_label, [member, list]);
}

export function rowsOf(value: JsonValue | undefined): JsonObject[] {
  return Array.isArray(value) ? value.filter(isObject) : [];
}

function incompleteFacts(coverage: JsonValue | undefined): JsonObject | undefined {
  if (!isObject(coverage) || coverage.complete !== false) return undefined;
  return Object.fromEntries(refs.incomplete_facts.flatMap((fact) => coverage[fact] === undefined ? [] : [[fact, coverage[fact]!]]));
}

function childIndexRow(row: JsonObject): JsonObject {
  const operators = Array.isArray(row.operators) ? row.operators : [];
  const incomplete = incompleteFacts(row.coverage);
  return {
    member: row.member!, compare: row.compare!, list: row.list!, conditions: rowsOf(row.conditions).length,
    ...(operators.includes(where.syntax.latest) ? { latest: true } : {}),
    ...(incomplete === undefined ? {} : { incomplete }),
  };
}

export function indexRows(rows: readonly JsonObject[]): JsonObject[] {
  return rows.map((row) => isChildRow(row) ? childIndexRow(row) : row);
}

export function childRowsByMember(rows: readonly JsonObject[]): ReadonlyMap<string, JsonObject> {
  return new Map(rows.filter(isChildRow).map((row) => [String(row.member), row]));
}

export function expandedRows(lists: Rows, children: ChildRows, expand: readonly ListChild[]): Readonly<Record<string, Rows>> {
  const expanded: Record<string, Record<string, JsonObject>> = {};
  const expandable = Object.keys(lists).filter((key) => (children.get(key)?.size ?? 0) > 0);
  if (!expandable.length) requestInvalid(answers.request.expand, errors.reasons.expand_none);
  for (const entry of expand) {
    if (!expandable.includes(entry.list)) requestInvalid(answers.request.expand, errors.reasons.expand_lists + expandable.join(texts.list_separator));
    const offered = children.get(entry.list)!;
    const row = offered.get(entry.child);
    if (row === undefined) requestInvalid(answers.request.expand, errors.reasons.expand_children + [...offered.values()].map((child) => childLabel(String(child.member), String(child.list))).join(texts.list_separator));
    expanded[entry.list] = { ...expanded[entry.list], [entry.child]: row! };
  }
  return expanded;
}
