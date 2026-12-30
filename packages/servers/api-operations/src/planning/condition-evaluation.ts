import { KEYS, compareModes, shared, type CompareMode, type JsonValue } from "@spotultra/server-core";
import { planningConfig } from "./config.js";
import { absentValue, boundOf, fieldOperand, fragmentCheck, operators, reading, type Primitive } from "./comparison-primitives.js";
import type { ConditionTest, SetCondition } from "./types.js";
import { normalized } from "./words.js";

const { where } = planningConfig;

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
  return conditions.filter((condition) => condition[KEYS.child] === undefined && taken.includes(condition[KEYS.compare]) && !condition[KEYS.member].slice(records.length).includes(shared.addresses.array_suffix)).map((condition) => ({ member: condition[KEYS.member], compare: condition[KEYS.compare] }));
}

export function readable(compare: CompareMode, value: unknown): boolean {
  return reading(compare, value) !== undefined;
}

export function absentOnly(condition: Pick<SetCondition, "tests">): boolean {
  return (condition.tests ?? []).some((test) => operators[test.operator]?.primitive === "absent");
}

export function takesPresent(condition: Pick<SetCondition, "tests">): boolean {
  return (condition.tests ?? []).some((test) => operators[test.operator]?.primitive === "present");
}

export function testsMet(condition: SetCondition): (value: unknown) => boolean {
  const tests = condition.tests ?? [];
  if (tests.some((test) => fragmentCheck(test.operator) !== undefined)) return fragmentsMet(tests);
  const present = takesPresent(condition);
  const absent = condition.or_absent === true || tests.some((test) => operators[test.operator]?.primitive === "absent");
  const checks = tests.map((test) => check(condition.compare, test));
  return (value) => {
    if (absentValue(condition.compare, value)) return absent;
    if (present) return true;
    const read = reading(condition.compare, value);
    return read !== undefined && checks.every((met) => met(read));
  };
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

export function expressionBranches(conditions: readonly SetCondition[]): number {
  return conditions.reduce((count, condition) => count * (condition.branches === undefined ? 1 : condition.branches.reduce((sum, branch) => sum + expressionBranches(branch), 0)), 1);
}

export function boundedAfter(conditions: readonly SetCondition[], member: string, oldest: number): boolean {
  return conditions.some((entry) => entry.branches !== undefined ? entry.branches.every((branch) => boundedAfter(branch, member, oldest)) : entry.member === member && (entry.tests ?? []).some((test) => operators[test.operator]?.primitive === "greater" && typeof test.operand === "string" && (orderedReading(compareModes.date, test.operand) ?? Number.NEGATIVE_INFINITY) >= oldest));
}
