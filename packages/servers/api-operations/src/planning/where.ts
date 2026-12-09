import { KEYS, compareModes, interleave, isObject, pattern, type CompareMode, type JsonValue } from "@spotultra/server-core";
import { planningConfig } from "./config.js";
import { formInvalid } from "./request.js";
import type { ConditionTest, SetCondition } from "./types.js";
import { normalized } from "./words.js";

type Primitive = "less" | "greater" | "equal" | "less_equal" | "greater_equal" | "present" | "absent" | "one_of" | "none_of" | "starts" | "ends" | "contains" | "some" | "none";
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

const { errors, texts, where } = planningConfig;
const reasons = errors.reasons;
const operators: Readonly<Record<string, Operator>> = where.operators;
const day = pattern(where.date.day);
const zoned = pattern(where.date.zoned);
const unzoned = pattern(where.date.unzoned);
const numberText = pattern(where.number.text);
const ordered: readonly string[] = where.ordered;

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

function fragmentCheck(word: string): FragmentCheck | undefined {
  return fragmentChecks[operators[word]?.primitive as Primitive];
}

export function fragmentOperatorsFor(compare: CompareMode): readonly string[] {
  return operatorsFor(compare).filter((word) => fragmentCheck(word) !== undefined);
}

function isAbsent(word: string): boolean {
  const absent: Primitive = "absent";
  return operators[word]?.primitive === absent || operators[word]?.primitive === "present";
}

export function takesOperators(compare: CompareMode): boolean {
  return ordered.includes(compare) && operatorsFor(compare).some((word) => !listsValues(word) && fragmentCheck(word) === undefined);
}

export function absentWord(compare: CompareMode): string | undefined {
  return operatorsFor(compare).find(isAbsent);
}

export function parseAbsent(given: JsonValue, ref: string, compare: CompareMode): Pick<SetCondition, "tests"> | undefined {
  const word = operatorsFor(compare).find((word) => isAbsent(word) && isObject(given) && Object.hasOwn(given, word));
  if (word === undefined || !isObject(given) || !Object.hasOwn(given, word)) return undefined;
  if (Object.keys(given).length !== 1 || (given as Readonly<Record<string, JsonValue>>)[word] !== true) formInvalid(ref, reasons.where_absent);
  return { tests: [{ operator: word, operand: true }] };
}

export function formsFor(compare: CompareMode): readonly string[] {
  return operatorsFor(compare);
}

export function fragmentSays(condition: Pick<SetCondition, "tests">): string | undefined {
  const test = condition.tests?.[0];
  const says = test === undefined ? undefined : operators[test.operator]?.says;
  return test === undefined || says === undefined || fragmentCheck(test.operator) === undefined ? undefined : interleave(where.fragment.reads, [says, JSON.stringify(test.operand)]);
}

export function fragmentAlso(condition: Pick<SetCondition, "tests">): string | undefined {
  const test = condition.tests?.[0];
  return test === undefined || fragmentCheck(test.operator) === undefined ? undefined : operators[test.operator]?.also;
}

export interface TestReading {
  readonly kind: "less" | "greater" | "absent" | "present" | "equal" | "less_equal" | "greater_equal" | "field";
  readonly operand: JsonValue;
  readonly at?: string;
  readonly whole_day: boolean;
}

export function testReadings(condition: Pick<SetCondition, "compare" | "tests">): readonly TestReading[] {
  return (condition.tests ?? []).flatMap((test): TestReading[] => {
    const primitive = operators[test.operator]?.primitive as Primitive | undefined;
    if (primitive === "absent" || primitive === "present") return [{ kind: primitive, operand: test.operand, whole_day: false }];
    if (isObject(test.operand)) return [{ kind: "field", operand: { [test.operator]: test.operand }, whole_day: false }];
    if (primitive === "equal" || primitive === "less_equal" || primitive === "greater_equal") return [{ kind: primitive, operand: test.operand, whole_day: false }];
    if (primitive !== "less" && primitive !== "greater") return [];
    const bound = boundOf(condition.compare, test.operand);
    if (bound === undefined) return [];
    const at = condition.compare === compareModes.date ? new Date(primitive === "less" ? bound.from : bound.until).toISOString() : undefined;
    return [{ kind: primitive, operand: test.operand, ...(at === undefined ? {} : { at }), whole_day: bound.until > bound.from }];
  });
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
  const parsed = typeof value === "string" && numberText.test(value.trim()) ? Number(value.trim()) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : undefined;
}

function listed(words: readonly string[]): string {
  return words.join(texts.list_separator);
}

export interface ChildForm {
  readonly none: boolean;
  readonly where: Readonly<Record<string, JsonValue>>;
}

export function parseChild(given: JsonValue, ref: string, compare: CompareMode, names: readonly string[]): ChildForm {
  const allowed = operatorsFor(compare);
  const entries = isObject(given) ? Object.entries(given as Readonly<Record<string, JsonValue>>) : [];
  const [word, inner] = entries.length === 1 && allowed.includes(entries[0]![0]) ? entries[0]! : [];
  const absent: Primitive = "none";
  const none = word !== undefined && operators[word]?.primitive === absent;
  if (none && inner === true) return { none, where: {} };
  if (!isObject(inner) || Object.keys(inner).length === 0) formInvalid(ref, reasons.where_child + listed(names));
  return { none, where: inner as Readonly<Record<string, JsonValue>> };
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

export function parseFragment(given: JsonValue, ref: string, compare: CompareMode): Pick<SetCondition, "tests"> | undefined {
  const allowed = fragmentOperatorsFor(compare);
  if (!isObject(given) || allowed.length === 0) return undefined;
  const entries = Object.entries(given as Readonly<Record<string, JsonValue>>);
  const [operator, operand] = entries[0] ?? [];
  if (entries.length !== 1 || operator === undefined || !allowed.includes(operator) || typeof operand !== "string" || normalized(operand).length < where.fragment.min_length) formInvalid(ref, reasons.where_fragment + listed(allowed));
  return { tests: [{ operator, operand: operand as string }] };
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
  const absent = primitives.some((operator) => operator.primitive === "absent" || operator.primitive === "present");
  if (modifier !== undefined && (modifier[1] !== true || absent)) form();
  if (absent && (stated.length !== 1 || stated[0]![1] !== true)) form();
  if (new Set(primitives.map((operator) => operator.bound)).size !== stated.length) form();
  const tests: ConditionTest[] = stated.map(([operator, operand]) => {
    if (!absent && fieldOperand(operand) === undefined && boundOf(compare, operand) === undefined) formInvalid(ref, reasons.where_bound);
    return { operator, operand };
  });
  validateInterval(compare, tests, ref);
  return { tests, ...(modifier === undefined ? {} : { or_absent: true }) };
}

function check(compare: CompareMode, test: ConditionTest): (value: number) => boolean {
  const primitive = operators[test.operator]?.primitive as Primitive | undefined;
  const bound = boundOf(compare, test.operand);
  if (bound === undefined) return () => false;
  if (primitive === "equal") return (value) => value === bound.from;
  if (primitive === "less_equal") return (value) => value <= bound.from;
  if (primitive === "greater_equal") return (value) => value >= bound.until;
  if (primitive === "less") return (value) => value < bound.from;
  if (primitive === "greater") return bound.until > bound.from ? (value) => value >= bound.until : (value) => value > bound.until;
  return () => false;
}

function fragmentsMet(tests: readonly ConditionTest[]): (value: unknown) => boolean {
  const checks = tests.map((test) => {
    const met = fragmentCheck(test.operator);
    const fragment = typeof test.operand === "string" ? normalized(test.operand) : "";
    return (value: string) => met !== undefined && fragment.length > 0 && met(value, fragment);
  });
  return (value) => typeof value === "string" && checks.every((met) => met(normalized(value)));
}

export function sameReading(compare: CompareMode, recordValue: unknown, stated: unknown): boolean {
  const bound = boundOf(compare, stated as JsonValue);
  const read = reading(compare, recordValue);
  if (bound === undefined || read === undefined) return false;
  return bound.until > bound.from ? read >= bound.from && read < bound.until : read === bound.from;
}

export function typedMatch(conditions: readonly { readonly member: string; readonly compare: CompareMode; readonly child?: unknown }[], records: string): { readonly member: string; readonly compare: CompareMode }[] {
  const taken: readonly string[] = where.match_as;
  return conditions.filter((condition) => condition[KEYS.child] === undefined && taken.includes(condition[KEYS.compare]) && !condition[KEYS.member].slice(records.length).includes(where.array_marker)).map((condition) => ({ member: condition[KEYS.member], compare: condition[KEYS.compare] }));
}

export function readable(compare: CompareMode, value: unknown): boolean {
  return reading(compare, value) !== undefined;
}

export function absentOnly(condition: Pick<SetCondition, "tests">): boolean {
  return (condition.tests ?? []).some((test) => operators[test.operator]?.primitive === "absent");
}

export function testsMet(condition: SetCondition): (value: unknown) => boolean {
  const tests = condition.tests ?? [];
  if (tests.some((test) => fragmentCheck(test.operator) !== undefined)) return fragmentsMet(tests);
  const present = tests.some((test) => operators[test.operator]?.primitive === "present");
  const absent = condition.or_absent === true || tests.some((test) => operators[test.operator]?.primitive === "absent");
  const checks = tests.map((test) => check(condition.compare, test));
  return (value) => {
    if (absentValue(condition.compare, value)) return absent;
    if (present) return true;
    const read = reading(condition.compare, value);
    return read !== undefined && checks.every((met) => met(read));
  };
}

export function fieldOperand(operand: JsonValue): string | undefined {
  return isObject(operand) && Object.keys(operand).length === 1 && typeof operand.field === "string" ? operand.field : undefined;
}

function validateInterval(compare: CompareMode, tests: readonly ConditionTest[], ref: string): void {
  if (tests.some((test) => operators[test.operator]?.primitive === "equal") && tests.length !== 1) formInvalid(ref, reasons.where_interval);
  const bounds = tests.filter((test) => boundOf(compare, test.operand) !== undefined);
  const lower = bounds.find((test) => operators[test.operator]?.bound === where.syntax.lower);
  const upper = bounds.find((test) => operators[test.operator]?.bound === where.syntax.upper);
  if (lower === undefined || upper === undefined) return;
  const left = boundOf(compare, lower.operand)!;
  const right = boundOf(compare, upper.operand)!;
  const minimum = left.until;
  const maximum = right.from;
  const inclusive = operators[lower.operator]?.primitive === "greater_equal" && operators[upper.operator]?.primitive === "less_equal";
  if (minimum > maximum || minimum === maximum && !inclusive) formInvalid(ref, reasons.where_interval);
}

export function countRange(condition: SetCondition, minimum: number, maximum: number): boolean | undefined {
  const tests = condition.tests ?? [];
  let lower = 0;
  let upper = Number.POSITIVE_INFINITY;
  for (const test of tests) {
    const operand = test.operand as number;
    const primitive = operators[test.operator]?.primitive;
    if (primitive === "equal") { lower = Math.max(lower, operand); upper = Math.min(upper, operand); }
    if (primitive === "greater") lower = Math.max(lower, operand + 1);
    if (primitive === "greater_equal") lower = Math.max(lower, operand);
    if (primitive === "less") upper = Math.min(upper, operand - 1);
    if (primitive === "less_equal") upper = Math.min(upper, operand);
  }
  if (lower > upper || maximum < lower || minimum > upper) return false;
  if (minimum >= lower && maximum <= upper) return true;
  return undefined;
}

export function conditionLeaves(conditions: readonly SetCondition[]): SetCondition[] {
  return conditions.flatMap((condition) => condition.branches !== undefined ? condition.branches.flatMap(conditionLeaves) : condition.group !== undefined ? conditionLeaves(condition.group.of) : [condition]);
}

export const orderedReading = reading;

export function conditionMembers(condition: SetCondition): string[] {
  return [...new Set([...(condition.coalesce ?? [condition.member]), ...(condition.tests ?? []).flatMap((test) => fieldOperand(test.operand) ?? [])])];
}

export function absentValue(compare: CompareMode, value: unknown): boolean {
  return value === undefined || value === null || value === where.empty_text && !ordered.includes(compare);
}

export function expressionBranches(conditions: readonly SetCondition[]): number {
  return conditions.reduce((count, condition) => count * (condition.branches === undefined ? 1 : condition.branches.reduce((sum, branch) => sum + expressionBranches(branch), 0)), 1);
}

export function boundedAfter(conditions: readonly SetCondition[], member: string, oldest: number): boolean {
  return conditions.some((entry) => entry.branches !== undefined ? entry.branches.every((branch) => boundedAfter(branch, member, oldest)) : entry.member === member && (entry.tests ?? []).some((test) => operators[test.operator]?.primitive === "greater" && typeof test.operand === "string" && (orderedReading(compareModes.date, test.operand) ?? Number.NEGATIVE_INFINITY) >= oldest));
}
