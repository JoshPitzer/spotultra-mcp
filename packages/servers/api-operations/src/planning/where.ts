import { isObject, type JsonValue } from "../shared/json.js";
import { pattern } from "../shared/pattern.js";
import { compareModes, type CompareMode } from "../sources/index.js";
import { planningConfig } from "./config.js";
import { formInvalid } from "./request.js";
import type { ConditionTest, SetCondition } from "./types.js";

type Primitive = "less" | "greater" | "absent" | "one_of" | "none_of";

const listPrimitives: readonly Primitive[] = ["one_of", "none_of"];

interface Operator {
  readonly compare: readonly string[];
  readonly primitive: string;
  readonly bound?: string;
}

interface Bound {
  readonly from: number;
  readonly until: number;
}

const { errors, texts, where } = planningConfig;
const reasons = errors.reasons;
const operators: Readonly<Record<string, Operator>> = where.operators;
const day = pattern(where.date.day);
const zoned = pattern(where.date.zoned);
const unzoned = pattern(where.date.unzoned);
const numberText = pattern(where.number.text);

export function operatorsFor(compare: CompareMode): readonly string[] {
  return Object.entries(operators).filter(([, operator]) => operator.compare.includes(compare)).map(([word]) => word);
}

function listsValues(word: string): boolean {
  return listPrimitives.includes(operators[word]?.primitive as Primitive);
}

export function excludesValues(word: string | undefined): boolean {
  const excluding: Primitive = "none_of";
  return word !== undefined && operators[word]?.primitive === excluding;
}

export function valueOperatorsFor(compare: CompareMode, excluding: boolean): readonly string[] {
  return operatorsFor(compare).filter((word) => listsValues(word) && (excluding || !excludesValues(word)));
}

export function takesOperators(compare: CompareMode): boolean {
  return operatorsFor(compare).some((word) => !listsValues(word));
}

function instant(text: string): number | undefined {
  const parsed = zoned.test(text) || day.test(text) ? Date.parse(text) : unzoned.test(text) ? Date.parse(text + where.date.utc_suffix) : Number.NaN;
  return Number.isNaN(parsed) ? undefined : parsed;
}

function dateBound(operand: JsonValue): Bound | undefined {
  if (typeof operand !== "string") return undefined;
  const from = instant(operand.trim());
  if (from === undefined) return undefined;
  if (!day.test(operand.trim())) return { from, until: from };
  const next = new Date(from);
  next.setUTCDate(next.getUTCDate() + where.date.day_step);
  return { from, until: next.getTime() };
}

function boundOf(compare: CompareMode, operand: JsonValue): Bound | undefined {
  if (compare === compareModes.date) return dateBound(operand);
  return typeof operand === "number" && Number.isFinite(operand) ? { from: operand, until: operand } : undefined;
}

function reading(compare: CompareMode, value: unknown): number | undefined {
  if (compare === compareModes.date) return typeof value === "string" ? instant(value.trim()) : undefined;
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  return typeof value === "string" && numberText.test(value.trim()) ? Number(value.trim()) : undefined;
}

function listed(words: readonly string[]): string {
  return words.join(texts.list_separator);
}

export function parseChild(given: JsonValue, ref: string, compare: CompareMode, names: readonly string[]): Readonly<Record<string, JsonValue>> {
  const allowed = operatorsFor(compare);
  const entries = isObject(given) ? Object.entries(given as Readonly<Record<string, JsonValue>>) : [];
  const inner = entries.length === 1 && allowed.includes(entries[0]![0]) ? entries[0]![1] : undefined;
  if (!isObject(inner) || Object.keys(inner).length === 0) formInvalid(ref, reasons.where_child + listed(names));
  return inner as Readonly<Record<string, JsonValue>>;
}

export interface ValueList {
  readonly operator: string;
  readonly values: readonly JsonValue[];
}

export function parseValues(given: JsonValue, ref: string, compare: CompareMode): ValueList | undefined {
  const allowed = valueOperatorsFor(compare, true);
  const form = (): never => formInvalid(ref, reasons.where_values + listed(allowed));
  if (Array.isArray(given)) form();
  if (!isObject(given)) return undefined;
  const entries = Object.entries(given as Readonly<Record<string, JsonValue>>);
  if (!entries.some(([word]) => allowed.includes(word))) return undefined;
  const [operator, values] = entries[0]!;
  if (entries.length !== 1 || !Array.isArray(values) || values.length === 0) form();
  const nested = (values as readonly JsonValue[]).some((value) => Array.isArray(value) || isObject(value) && Object.keys(value).some((word) => allowed.includes(word)));
  if (nested) form();
  return { operator, values: values as readonly JsonValue[] };
}

export function parseTests(given: JsonValue, ref: string, compare: CompareMode): Pick<SetCondition, "tests" | "or_absent"> {
  const allowed = operatorsFor(compare);
  const form = (): never => formInvalid(ref, reasons.where_form + listed(allowed));
  if (!isObject(given)) form();
  const entries = Object.entries(given as Readonly<Record<string, JsonValue>>);
  const modifier = entries.find(([word]) => word === where.or_absent);
  const stated = entries.filter(([word]) => word !== where.or_absent);
  const unknown = stated.filter(([word]) => !allowed.includes(word)).map(([word]) => word);
  if (unknown.length) formInvalid(ref, reasons.where_operator + listed(allowed));
  if (stated.length === 0) form();
  const primitives = stated.map(([word]) => operators[word]!);
  const absent = primitives.some((operator) => operator.primitive === "absent");
  if (modifier !== undefined && (modifier[1] !== true || absent)) form();
  if (absent && (stated.length !== 1 || stated[0]![1] !== true)) form();
  if (new Set(primitives.map((operator) => operator.bound)).size !== stated.length) form();
  const tests: ConditionTest[] = stated.map(([operator, operand]) => {
    if (!absent && boundOf(compare, operand) === undefined) formInvalid(ref, reasons.where_bound);
    return { operator, operand };
  });
  return { tests, ...(modifier === undefined ? {} : { or_absent: true }) };
}

function check(compare: CompareMode, test: ConditionTest): (value: number) => boolean {
  const primitive = operators[test.operator]?.primitive as Primitive | undefined;
  const bound = boundOf(compare, test.operand);
  if (bound === undefined) return () => false;
  if (primitive === "less") return (value) => value < bound.from;
  if (primitive === "greater") return bound.until > bound.from ? (value) => value >= bound.until : (value) => value > bound.until;
  return () => false;
}

export function testsMet(condition: SetCondition): (value: unknown) => boolean {
  const tests = condition.tests ?? [];
  const absent = condition.or_absent === true || tests.some((test) => operators[test.operator]?.primitive === "absent");
  const checks = tests.map((test) => check(condition.compare, test));
  return (value) => {
    if (value === undefined || value === null) return absent;
    const read = reading(condition.compare, value);
    return read !== undefined && checks.every((met) => met(read));
  };
}
