import { canonicalJson, compareModes, digestHex, interleave, isObject, type JsonObject, type JsonValue } from "@spotultra/server-core";
import { planningConfig } from "./config.js";
import { requestInvalid } from "./request.js";
import type { ListChild, Plan } from "./types.js";

type Rows = Readonly<Record<string, JsonObject>>;
type ChildRows = ReadonlyMap<string, ReadonlyMap<string, JsonObject>>;

const { answers, errors, limits, refs, texts, where } = planningConfig;
const formNames = refs.condition_forms;
const formTexts: Readonly<Record<string, string>> = {
  [formNames.expressions]: where.expressions_says,
  [formNames.absent]: texts.absent_says,
  [formNames.several_values]: texts.several_values_says,
  [formNames.fragment]: texts.fragment_says,
  [formNames.bounds]: texts.bounds_says,
  [formNames.child_list]: texts.child_list_says,
};
const formsSha256 = digestHex(canonicalJson(formTexts));

interface CatalogOptions {
  readonly expanded?: Plan["expanded"];
  readonly condition_forms_seen?: string;
}

export function isChildRow(row: JsonObject): boolean {
  return row.compare === compareModes.child_list;
}

export function childLabel(member: string, list: string): string {
  return interleave(texts.child_member_label, [member, list]);
}

function rowsOf(value: JsonValue | undefined): JsonObject[] {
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

function withExpanded(list: JsonObject, rows: Rows | undefined): JsonObject {
  return rows === undefined ? list : { ...list, conditions: rowsOf(list.conditions).map((row) => rows[String(row.member)] ?? row) };
}

function enumerationKey(row: JsonObject): string | undefined {
  return Array.isArray(row.values) ? canonicalJson({ values: row.values, meanings: row.meanings ?? null }) : undefined;
}

function enumerations(rows: readonly JsonObject[]): JsonObject[] {
  return rows.flatMap((row) => [...(enumerationKey(row) === undefined ? [] : [row]), ...enumerations(rowsOf(row.conditions))]);
}

function sharedValueSets(lists: Rows): { readonly lists: Rows; readonly value_sets: Rows } {
  const all = Object.values(lists).flatMap((list) => enumerations(rowsOf(list.conditions)));
  const uses = new Map<string, JsonObject[]>();
  for (const row of all) uses.set(enumerationKey(row)!, [...uses.get(enumerationKey(row)!) ?? [], row]);
  const shared = [...uses].filter(([, rows]) => rows.length >= limits.value_set_min_uses);
  const ids = new Map(shared.map(([key], index) => [key, refs.value_set_prefix + String(index)]));
  const value_sets = Object.fromEntries(shared.map(([key, [row]]) => [ids.get(key)!, { values: row!.values!, ...(row!.meanings === undefined ? {} : { meanings: row!.meanings }) }]));
  const rewrite = (row: JsonObject): JsonObject => {
    const nested = Array.isArray(row.conditions) ? { conditions: rowsOf(row.conditions).map(rewrite) } : {};
    const key = enumerationKey(row);
    const id = key === undefined ? undefined : ids.get(key);
    if (id === undefined) return { ...row, ...nested };
    const { values: _values, meanings: _meanings, ...rest } = row;
    return { ...rest, ...nested, values_in: id };
  };
  return { lists: Object.fromEntries(Object.entries(lists).map(([key, list]) => [key, { ...list, conditions: rowsOf(list.conditions).map(rewrite) }])), value_sets };
}

function formsView(lists: Rows, seen: string | undefined): JsonObject {
  const used = new Set(Object.values(lists).flatMap((list) => Array.isArray(list.forms) ? list.forms.map(String) : []));
  const names = Object.keys(formTexts).filter((name) => used.has(name));
  if (!names.length) return {};
  const shown = seen === formsSha256 ? {} : { texts: Object.fromEntries(names.map((name) => [name, formTexts[name]!])) };
  return { condition_forms: { sha256: formsSha256, names, ...shown } };
}

export function conditionForms(lists: Rows, options: CatalogOptions = {}): JsonObject {
  if (!Object.keys(lists).length) return {};
  const shown = Object.fromEntries(Object.entries(lists).map(([key, list]) => [key, withExpanded(list, options.expanded?.[key])]));
  const shared = sharedValueSets(shown);
  return {
    lists: shared.lists as unknown as JsonValue,
    ...(Object.keys(shared.value_sets).length ? { value_sets: shared.value_sets as unknown as JsonValue } : {}),
    ...formsView(lists, options.condition_forms_seen),
  };
}
