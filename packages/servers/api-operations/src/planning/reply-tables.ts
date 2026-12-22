import { canonicalJson, isObject, type JsonObject, type JsonValue } from "@spotultra/server-core";
import { planningConfig } from "./config.js";
import { branchMembers, branchOptional, memberFormEntries } from "./question-shape.js";
import type { Question } from "./types.js";

const { answers, limits, refs } = planningConfig;
const names = refs.replies;
const view = refs.form_view;
const columns = refs.tables;
const keys = refs.table_keys;
const modes = answers.modes;
const elementForms = refs.element_forms;
const dropped: readonly string[] = view.dropped;
const flags: readonly string[] = view.flags;
const conditionDropped: readonly string[] = view.condition_dropped;
const expandedKept: readonly string[] = view.expanded_kept;
const underEnds: readonly string[] = refs.under_ends;

export interface FormRow {
  readonly ref: string;
  readonly form: JsonObject | null;
  readonly ask?: string;
}

function holding(entries: readonly JsonObject[], field: string): JsonObject[] {
  return entries.filter((entry) => entry[field] !== undefined && entry[field] !== null);
}

function keyedApart(entries: readonly JsonObject[], key: string): boolean {
  const keys = entries.map((entry) => entry[key]);
  return keys.every((value) => value !== undefined && value !== null) && new Set(keys.map(String)).size === keys.length;
}

export function table(entries: readonly JsonObject[], fields: readonly string[], key: string, kept: readonly string[] = [key]): JsonObject | undefined {
  if (!entries.length) return undefined;
  const all = [...new Set([...fields, ...entries.flatMap((entry) => Object.keys(entry))])].filter((field) => holding(entries, field).length > 0);
  const column = (field: string): boolean => {
    const rows = holding(entries, field);
    return field === key || kept.includes(field) || rows.length * limits.column_share >= entries.length || !keyedApart(rows, key);
  };
  const shown = all.filter(column);
  const rare = all.filter((field) => !shown.includes(field));
  const keyed = (field: string): JsonObject => Object.fromEntries(holding(entries, field).map((entry) => [String(entry[key]), entry[field]!]));
  return {
    [names.columns]: shown,
    [names.rows]: entries.map((entry) => shown.map((field) => entry[field] ?? null)),
    ...Object.fromEntries(rare.map((field) => [field, keyed(field)])),
  };
}

export function tableOf(name: string, entries: readonly JsonObject[], fields: readonly string[], key: string = keys.ref, kept: readonly string[] = [key]): JsonObject {
  const shown = table(entries, fields, key, kept);
  return shown === undefined ? {} : { [name]: shown };
}

function commonPrefix(texts: readonly string[]): string {
  const [first = ""] = texts;
  let length = first.length;
  for (const text of texts) while (length > 0 && !text.startsWith(first.slice(0, length))) length -= 1;
  const prefix = first.slice(0, length);
  const end = Math.max(...underEnds.map((mark) => prefix.lastIndexOf(mark)));
  return prefix.slice(0, end + 1);
}

function branchName(branch: JsonObject): JsonValue {
  return branch[view.name] ?? branch[view.value] ?? null;
}

function branchUnder(branches: readonly JsonObject[]): string {
  const members = branches.flatMap(branchMembers);
  const prefix = commonPrefix(members);
  const [mark = ""] = underEnds;
  const named = branches.every((branch) => branchMembers(branch).every((member) => member.startsWith(prefix + String(branchName(branch)) + mark)));
  return named && members.length ? prefix + refs.branch_placeholder + mark : prefix;
}

function relative(under: string, branch: JsonValue, member: string): string {
  return member.slice(under.split(refs.branch_placeholder).join(String(branch)).length);
}

export class ReplyForms {
  private readonly formKeys = new Map<string, string>();
  private readonly formBodies: JsonObject[] = [];
  private readonly valueKeys = new Map<string, string>();
  private readonly valueLists: JsonValue[] = [];
  private readonly operatorKeys = new Map<string, string>();
  private readonly operatorLists: JsonValue[] = [];
  private allocated = 0;

  form(forms: JsonObject): string {
    const at = this.allocated;
    this.allocated += 1;
    const body = this.body(forms);
    const canonical = canonicalJson(body);
    const known = this.formKeys.get(canonical);
    if (known !== undefined) {
      this.allocated = at;
      return known;
    }
    const key = refs.form_prefix + String(at + 1);
    this.formKeys.set(canonical, key);
    this.formBodies[at] = body;
    return key;
  }

  values(list: JsonValue): string {
    const canonical = canonicalJson(list);
    const known = this.valueKeys.get(canonical);
    if (known !== undefined) return known;
    const key = refs.value_set_prefix + String(this.valueLists.length + 1);
    this.valueKeys.set(canonical, key);
    this.valueLists.push(list);
    return key;
  }

  operators(list: JsonValue): string {
    const canonical = canonicalJson(list);
    const known = this.operatorKeys.get(canonical);
    if (known !== undefined) return known;
    const key = refs.operator_set_prefix + String(this.operatorLists.length + 1);
    this.operatorKeys.set(canonical, key);
    this.operatorLists.push(list);
    return key;
  }

  rows(entries: readonly FormRow[]): JsonObject[] {
    return entries.map((entry) => ({ [keys.ref]: entry.ref, ...(entry.ask === undefined ? {} : { [names.ask]: entry.ask }), [names.form]: entry.form === null ? null : this.form(entry.form) }));
  }

  questions(questions: readonly Question[]): JsonObject {
    return tableOf(names.questions, this.rows(questions.map(questionRow)), columns.questions);
  }

  optional(entries: readonly FormRow[]): JsonObject {
    return tableOf(names.optional, this.rows(entries), columns.optional);
  }

  toJson(): JsonObject {
    return {
      ...(this.formBodies.length ? { [names.forms]: Object.fromEntries(this.formBodies.map((body, index) => [refs.form_prefix + String(index + 1), body])) } : {}),
      ...(this.valueLists.length ? { [names.values]: Object.fromEntries(this.valueLists.map((list, index) => [refs.value_set_prefix + String(index + 1), list])) } : {}),
      ...(this.operatorLists.length ? { [names.operators]: Object.fromEntries(this.operatorLists.map((list, index) => [refs.operator_set_prefix + String(index + 1), list])) } : {}),
    };
  }

  conditions(rows: readonly JsonObject[]): JsonObject {
    const plain = rows.filter((row) => !Array.isArray(row[view.conditions]) && typeof row[view.conditions] !== "number");
    const children = rows.filter((row) => !plain.includes(row));
    return {
      ...tableOf(names.conditions, plain.map((row) => this.condition(row)), columns.conditions, keys.member),
      ...tableOf(names.child_lists, children.map((row) => this.childList(row)), columns.child_lists, keys.member),
    };
  }

  private condition(row: JsonObject): JsonObject {
    const listed = row[view.values];
    const kept = Object.entries(row).filter(([key]) => !conditionDropped.includes(key) && key !== view.values).map(([key, value]) => [key, key === view.lookup && isObject(value) ? withoutSays(value) : value]);
    const offered = row[view.operators];
    return { ...Object.fromEntries(kept), ...(Array.isArray(offered) ? { [view.operators]: this.operators(offered) } : {}), ...(Array.isArray(listed) ? { [names.values]: this.values(listed) } : {}) };
  }

  private childList(row: JsonObject): JsonObject {
    const nested = row[view.conditions];
    if (!Array.isArray(nested)) {
      const { [view.operators]: _operators, [view.compare]: _compare, ...index } = row;
      return index;
    }
    const full = Object.fromEntries(Object.entries(row).filter(([key]) => expandedKept.includes(key)));
    return {
      [keys.member]: row[keys.member]!, [view.list]: row[view.list] ?? null, [view.conditions]: nested.length,
      [names.expanded]: { ...full, ...this.conditions(nested.filter(isObject)) },
    };
  }

  private body(forms: JsonObject): JsonObject {
    return Object.fromEntries(Object.entries(forms).flatMap(([key, value]) => this.entry(key, value)));
  }

  private entry(key: string, value: JsonValue): [string, JsonValue][] {
    if (dropped.includes(key)) return [];
    if (flags.includes(key)) return value === false ? [] : [[key, true]];
    if (key === elementForms.id) return [[key, true]];
    if (key === elementForms.token) return value === true ? [[key, true]] : [];
    if (key === names.narrow_by && Array.isArray(value)) return [[key, Object.fromEntries(value.filter(isObject).map((entry) => [String(entry[view.member]), this.values(entry[view.values] ?? [])]))]];
    if (key === modes.set && isObject(value)) return [[key, value[view.conditions_in] ?? true]];
    if (key === view.format) return isObject(value) && value[view.named] !== undefined ? [[names.format, value[view.named]!]] : [];
    if (key === view.values && Array.isArray(value)) return [[key, this.values(value)]];
    if (key === names.default && isObject(value)) return Object.entries(value);
    if (key === modes.branch && Array.isArray(value)) return [[key, this.branch(value.filter(isObject))]];
    return [[key, value]];
  }

  private branch(branches: readonly JsonObject[]): JsonObject {
    if (branches.every((branch) => branch[names.members] === undefined)) return table(branches.map((branch) => ({ [keys.branch]: branchName(branch) })), [keys.branch], keys.branch) ?? {};
    const under = branchUnder(branches);
    const rows = branches.map((branch) => {
      const name = branchName(branch);
      const local = (member: string): string => relative(under, name, member);
      const optional = branchOptional(branch).map(local);
      const forms = memberFormEntries(branch).map(([member, entry]) => [local(member), this.form(entry)]);
      return {
        [keys.branch]: name, [names.members]: branchMembers(branch).map(local),
        ...(optional.length ? { [names.optional]: optional } : {}),
        ...(forms.length ? { [names.forms]: Object.fromEntries(forms) } : {}),
      };
    });
    const shown = table(rows, columns.branch, keys.branch, columns.branch) ?? {};
    return { ...(under.length ? { [names.under]: under } : {}), ...shown };
  }
}

function withoutSays(value: JsonObject): JsonObject {
  const { [names.says]: _says, ...rest } = value;
  return rest;
}

function questionRow(question: Question): FormRow {
  return { ref: question.ref, form: question.answer_forms, ...(question.note === undefined ? {} : { ask: question.note }) };
}
