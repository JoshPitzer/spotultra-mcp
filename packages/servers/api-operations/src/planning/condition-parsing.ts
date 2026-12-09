import { isObject, type CompareMode, type JsonValue } from "@spotultra/server-core";
import { planningConfig } from "./config.js";
import { boundOf, fieldOperand, fragmentOperatorsFor, isAbsent, operators, operatorsFor, valueOperatorsFor, type Primitive } from "./comparison-primitives.js";
import { formInvalid } from "./request.js";
import type { ConditionTest, SetCondition } from "./types.js";
import { normalized } from "./words.js";

const { errors, texts, where } = planningConfig;
const reasons = errors.reasons;

export function parseAbsent(given: JsonValue, ref: string, compare: CompareMode): Pick<SetCondition, "tests"> | undefined {
  const word = operatorsFor(compare).find((word) => isAbsent(word) && isObject(given) && Object.hasOwn(given, word));
  if (word === undefined || !isObject(given) || !Object.hasOwn(given, word)) return undefined;
  if (Object.keys(given).length !== 1 || (given as Readonly<Record<string, JsonValue>>)[word] !== true) formInvalid(ref, reasons.where_absent);
  return { tests: [{ operator: word, operand: true }] };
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
