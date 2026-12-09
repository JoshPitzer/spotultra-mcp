import { compareModes, isObject, pattern, type CompareMode, type JsonValue } from "@spotultra/server-core";
import { planningConfig } from "./config.js";

export type Primitive = "less" | "greater" | "equal" | "less_equal" | "greater_equal" | "present" | "absent" | "one_of" | "none_of" | "starts" | "ends" | "contains" | "some" | "none";

type FragmentCheck = (value: string, fragment: string) => boolean;

const listPrimitives: readonly Primitive[] = ["one_of", "none_of"];

const fragmentChecks: Readonly<Partial<Record<Primitive, FragmentCheck>>> = {
  starts: (value, fragment) => value.startsWith(fragment),
  ends: (value, fragment) => value.endsWith(fragment),
  contains: (value, fragment) => value.includes(fragment),
};

interface Operator {
  readonly compare: readonly string[];
  readonly primitive: string;
  readonly bound?: string;
  readonly says?: string;
  readonly also?: string;
}

interface Bound {
  readonly from: number;
  readonly until: number;
}

const { where } = planningConfig;
export const operators: Readonly<Record<string, Operator>> = where.operators;
const day = pattern(where.date.day);
const zoned = pattern(where.date.zoned);
const unzoned = pattern(where.date.unzoned);
const numberText = pattern(where.number.text);
const ordered: readonly string[] = where.ordered;

export function operatorsFor(compare: CompareMode): readonly string[] {
  return Object.entries(operators).filter(([, operator]) => operator.compare.includes(compare)).map(([word]) => word);
}

export function listsValues(word: string): boolean {
  return listPrimitives.includes(operators[word]?.primitive as Primitive);
}

export function excludesValues(word: string | undefined): boolean {
  const excluding: Primitive = "none_of";
  return word !== undefined && operators[word]?.primitive === excluding;
}

export function valueOperatorsFor(compare: CompareMode, excluding: boolean): readonly string[] {
  return operatorsFor(compare).filter((word) => listsValues(word) && (excluding || !excludesValues(word)));
}

export function fragmentCheck(word: string): FragmentCheck | undefined {
  return fragmentChecks[operators[word]?.primitive as Primitive];
}

export function fragmentOperatorsFor(compare: CompareMode): readonly string[] {
  return operatorsFor(compare).filter((word) => fragmentCheck(word) !== undefined);
}

export function isAbsent(word: string): boolean {
  const absent: Primitive = "absent";
  return operators[word]?.primitive === absent || operators[word]?.primitive === "present";
}

export function takesOperators(compare: CompareMode): boolean {
  return ordered.includes(compare) && operatorsFor(compare).some((word) => !listsValues(word) && fragmentCheck(word) === undefined);
}

export function absentWord(compare: CompareMode): string | undefined {
  return operatorsFor(compare).find(isAbsent);
}

export function formsFor(compare: CompareMode): readonly string[] {
  return operatorsFor(compare);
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

export function boundOf(compare: CompareMode, operand: JsonValue): Bound | undefined {
  if (compare === compareModes.date) return dateBound(operand);
  return typeof operand === "number" && Number.isFinite(operand) ? { from: operand, until: operand } : undefined;
}

export function reading(compare: CompareMode, value: unknown): number | undefined {
  if (compare === compareModes.date) return typeof value === "string" ? instant(value.trim()) : undefined;
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  const parsed = typeof value === "string" && numberText.test(value.trim()) ? Number(value.trim()) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : undefined;
}

export function fieldOperand(operand: JsonValue): string | undefined {
  return isObject(operand) && Object.keys(operand).length === 1 && typeof operand.field === "string" ? operand.field : undefined;
}

export function absentValue(compare: CompareMode, value: unknown): boolean {
  return value === undefined || value === null || value === where.empty_text && !ordered.includes(compare);
}
