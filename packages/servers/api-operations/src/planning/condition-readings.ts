import { compareModes, interleave, isObject, type JsonValue } from "@spotultra/server-core";
import { planningConfig } from "./config.js";
import { boundOf, fragmentCheck, operators, type Primitive } from "./comparison-primitives.js";
import type { SetCondition } from "./types.js";

const { where } = planningConfig;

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
