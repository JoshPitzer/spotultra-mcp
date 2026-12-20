import { isObject } from "../shared/json.js";
import { pattern } from "../shared/pattern.js";
import { interleave } from "../shared/interleave.js";
import { sourcesConfig } from "./config.js";
import type { CompareMode, ShapeTypeName } from "./types.js";

interface ObjectShape {
  readonly required?: Readonly<Record<string, string>>;
  readonly optional?: Readonly<Record<string, string>>;
  readonly exactly_one_of?: readonly string[];
  readonly at_most_one_of?: readonly string[];
  readonly select?: string;
  readonly shapes?: Readonly<Record<string, string>>;
  readonly one_of?: readonly string[];
  readonly present_when?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
}

const { shape, errors } = sourcesConfig;
const text = errors.violations;
const shapes: Readonly<Record<string, ObjectShape>> = shape.shapes;
const vocabularies: Readonly<Record<string, readonly string[]>> = shape.vocabularies;

export const compareModes = Object.freeze(Object.fromEntries(shape.vocabularies.compare.map((mode) => [mode, mode]))) as Readonly<Record<CompareMode, CompareMode>>;
export { KEYS } from "./config.js";
const types = shape.type_names as { readonly [K in ShapeTypeName]: K };
const patterns = new Map(Object.entries(shape.patterns).map(([name, entry]) => [name, pattern(entry)]));

function member(path: string, key: string): string {
  return path + text.path_member + key;
}

function element(path: string, index: number): string {
  return path + text.index_open + String(index) + text.index_close;
}

function split(type: string): readonly [ShapeTypeName, string] {
  const at = type.indexOf(shape.type_separator);
  return at < 0 ? [type as ShapeTypeName, ""] : [type.slice(0, at) as ShapeTypeName, type.slice(at + shape.type_separator.length)];
}

class Violations {
  readonly items: string[] = [];
  constructor(readonly limit: number) {}
  add(parts: readonly string[], values: readonly string[]): void {
    if (this.items.length < this.limit) this.items.push(interleave(parts, values));
  }
  get full(): boolean {
    return this.items.length >= this.limit;
  }
}

function vocabulary(name: string): readonly string[] {
  return Object.hasOwn(vocabularies, name) ? vocabularies[name]! : [];
}

function scalar(value: unknown): boolean {
  return typeof value === "string" || typeof value === "boolean" || typeof value === "number" && Number.isFinite(value);
}

function fewer(value: unknown, path: string, out: Violations): void {
  if (Array.isArray(value) && value.length < shape.minimum_items) out.add(text.too_few, [String(shape.minimum_items), path]);
}

function checkType(value: unknown, type: string, path: string, out: Violations): void {
  if (out.full) return;
  const [head, rest] = split(type);
  switch (head) {
    case types.text:
      if (typeof value !== "string") out.add(text.wrong_type, [type, path]);
      return;
    case types.boolean:
      if (typeof value !== "boolean") out.add(text.wrong_type, [type, path]);
      return;
    case types.integer:
      if (!Number.isSafeInteger(value)) out.add(text.wrong_type, [type, path]);
      return;
    case types.positive:
      if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) out.add(text.wrong_type, [type, path]);
      return;
    case types.several:
      fewer(value, path, out);
      checkType(value, types.distinct + shape.type_separator + rest, path, out);
      return;
    case types.plural:
      fewer(value, path, out);
      checkType(value, types.list + shape.type_separator + rest, path, out);
      return;
    case types.json:
      return;
    case types.constant:
      if (JSON.stringify(value) !== rest) out.add(text.wrong_type, [type, path]);
      return;
    case types.scalar:
      if (!scalar(value)) out.add(text.wrong_type, [type, path]);
      return;
    case types.pattern:
      if (typeof value !== "string" || !patterns.get(rest)?.test(value)) out.add(text.wrong_type, [type, path]);
      return;
    case types.map:
      if (!isObject(value)) { out.add(text.wrong_type, [type, path]); return; }
      for (const [key, entry] of Object.entries(value)) checkType(entry, rest, member(path, key), out);
      return;
    case types.nullable:
      if (value !== null) checkType(value, rest, path, out);
      return;
    case types.list:
      if (!Array.isArray(value)) { out.add(text.wrong_type, [type, path]); return; }
      value.forEach((item, index) => checkType(item, rest, element(path, index), out));
      return;
    case types.distinct: {
      if (!Array.isArray(value)) { out.add(text.wrong_type, [type, path]); return; }
      if (value.length === 0) out.add(text.empty_list, [path]);
      const seen = new Set<string>();
      value.forEach((item, index) => {
        checkType(item, rest, element(path, index), out);
        const key = JSON.stringify(item) ?? String(item);
        if (seen.has(key)) out.add(text.repeated_entry, [key, element(path, index)]);
        seen.add(key);
      });
      return;
    }
    case types.vocabulary:
      if (typeof value !== "string" || !vocabulary(rest).includes(value)) out.add(text.unknown_value, [JSON.stringify(value) ?? String(value), path]);
      return;
    case types.keys_of: {
      const known = vocabulary(rest);
      if (!isObject(value) || Object.values(value).some((entry) => typeof entry !== "string")) { out.add(text.wrong_type, [type, path]); return; }
      const keys = Object.keys(value);
      if (keys.length !== known.length || known.some((key) => !keys.includes(key))) out.add(text.keys_differ, [known.join(text.list_separator), path]);
      return;
    }
    case types.one_of: {
      for (const option of rest.split(shape.union_separator)) {
        const trial = new Violations(out.limit);
        checkType(value, option, path, trial);
        if (trial.items.length === 0) return;
      }
      out.add(text.no_shape, [path]);
      return;
    }
    case types.object:
      checkObject(value, rest, path, out);
      return;
    default:
      out.add(text.wrong_type, [type, path]);
  }
}

function checkObject(value: unknown, name: string, path: string, out: Violations): void {
  const definition = Object.hasOwn(shapes, name) ? shapes[name] : undefined;
  if (!definition || !isObject(value)) { out.add(text.wrong_type, [name, path]); return; }
  if (definition.select !== undefined) {
    const selector = value[definition.select];
    const target = typeof selector === "string" && definition.shapes && Object.hasOwn(definition.shapes, selector) ? definition.shapes[selector] : undefined;
    if (target === undefined) { out.add(text.unknown_value, [JSON.stringify(selector) ?? String(selector), member(path, definition.select)]); return; }
    checkObject(value, target, path, out);
    return;
  }
  if (definition.one_of !== undefined) {
    for (const option of definition.one_of) {
      const trial = new Violations(out.limit);
      checkObject(value, option, path, trial);
      if (trial.items.length === 0) return;
    }
    out.add(text.no_shape, [path]);
    return;
  }
  const required = definition.required ?? {};
  const optional = definition.optional ?? {};
  for (const key of Object.keys(value)) {
    if (!Object.hasOwn(required, key) && !Object.hasOwn(optional, key)) out.add(text.unknown_key, [key, path]);
  }
  for (const [key, type] of Object.entries(required)) {
    if (!Object.hasOwn(value, key)) out.add(text.missing_key, [key, path]);
    else checkType(value[key], type, member(path, key), out);
  }
  for (const [key, type] of Object.entries(optional)) {
    if (Object.hasOwn(value, key)) checkType(value[key], type, member(path, key), out);
  }
  const exclusive = definition.exactly_one_of;
  if (exclusive !== undefined && exclusive.filter((key) => Object.hasOwn(value, key)).length !== 1) out.add(text.exactly_one, [exclusive.join(text.list_separator), path]);
  const atMostOne = definition.at_most_one_of;
  if (atMostOne !== undefined && atMostOne.filter((key) => Object.hasOwn(value, key)).length > 1) out.add(text.at_most_one, [atMostOne.join(text.list_separator), path]);
  for (const [key, when] of Object.entries(definition.present_when ?? {})) {
    const due = Object.entries(when).every(([other, expected]) => value[other] === expected);
    const where = Object.entries(when).map(([other, expected]) => other + text.condition_equals + JSON.stringify(expected)).join(text.list_separator);
    if (due && !Object.hasOwn(value, key)) out.add(text.present_missing, [key, where, path]);
    if (!due && Object.hasOwn(value, key)) out.add(text.present_refused, [key, where, path]);
  }
}

export function shapeViolations(value: unknown, shapeName: string, limit: number): readonly string[] {
  const out = new Violations(limit);
  checkObject(value, shapeName, text.path_root, out);
  return out.items;
}
