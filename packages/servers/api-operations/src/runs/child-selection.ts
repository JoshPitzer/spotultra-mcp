import { planningConfig } from "../planning/config.js";
import { canonicalJson, sameNameKey, compareModes } from "@spotultra/server-core";
import { countRange, type SetCondition } from "../planning/index.js";
import { readable, orderedReading } from "../planning/where.js";
import { memberValue, satisfies, type SelectionTruth } from "./match.js";

export interface ChildEvaluation {
  readonly truth: SelectionTruth;
  readonly meeting: readonly unknown[];
  readonly matching: number;
  readonly minimum?: number;
  readonly maximum?: number;
  readonly missing?: number;
  readonly chosen?: unknown;
}

export function evaluateChildren(condition: SetCondition, records: readonly unknown[], complete: boolean): ChildEvaluation {
  const child = condition.child!;
  const covered = complete && (child.coverage?.complete !== false || child.coverage.complete_below !== undefined && records.length < child.coverage.complete_below || windowCovered(condition, records));
  if (child.latest !== undefined) {
    const order = child.latest;
    const values = records.map((record) => ({ record, at: orderedReading(compareModes.date, memberValue(record, child.records, order.member)) }));
    if (records.length === 0) return { truth: covered || complete && order.includes_newest === true ? false : undefined, meeting: [], matching: 0 };
    if (values.some((value) => value.at === undefined)) return { truth: undefined, meeting: [], matching: 0 };
    const newest = values.reduce((newest, value) => Math.max(newest, value.at!), Number.NEGATIVE_INFINITY);
    let candidates = values.filter((value) => value.at === newest).map((value) => value.record);
    if (candidates.length > 1 && order.tie_breaker !== undefined && order.tie_direction !== undefined) {
      const tie = (record: unknown): unknown => {
        const value = memberValue(record, child.records, order.tie_breaker!);
        return child.latest_tie_compare === compareModes.number || child.latest_tie_compare === compareModes.date ? orderedReading(child.latest_tie_compare, value) : value;
      };
      const keys = candidates.map(tie);
      if (keys.every((key) => typeof key === "string") || keys.every((key) => typeof key === "number" && Number.isFinite(key))) {
        candidates = candidates.filter((record) => keys.every((key) => order.tie_direction === "ascending" ? (tie(record) as string) <= (key as string) : (tie(record) as string) >= (key as string)));
      }
    }
    const tieResolved = candidates.length === 1 && (values.some((value) => value.at! < newest) || order.tie_breaker !== undefined && order.tie_direction !== undefined);
    const proven = covered || complete && order.includes_newest === true || order.newest_first === true && values[0]?.at === newest && tieResolved;
    if (!proven || candidates.length !== 1) return { truth: undefined, meeting: [], matching: 0 };
    const chosen = candidates[0];
    const truth = satisfies(chosen, child.records, child.where, new Map());
    return { truth, meeting: [chosen], matching: truth ? 1 : 0, chosen };
  }
  const meeting = records.filter((record) => satisfies(record, child.records, child.where, new Map()));
  if (child.count !== undefined) {
    let minimum = meeting.length;
    let missing = 0;
    if (child.distinct_by !== undefined) {
      const field = child.distinct_by;
      const comparison = child.distinct_compare;
      const known = new Set<string>();
      for (const record of meeting) {
        const value = memberValue(record, child.records, field);
        if (value === undefined || value === null || value === "" || typeof value === "object" || comparison !== undefined && (comparison === compareModes.date || comparison === compareModes.number) && !readable(comparison, value)) { missing += 1; continue; }
        const key = comparison === compareModes.date || comparison === compareModes.number ? orderedReading(comparison, value) : comparison !== compareModes.fixed_values && typeof value === "string" ? sameNameKey(value) : value;
        known.add(canonicalJson(key));
      }
      minimum = known.size;
    }
    const maximum = covered ? minimum + missing : Number.POSITIVE_INFINITY;
    return { truth: countRange(child.count, minimum, maximum), meeting, matching: meeting.length, minimum, maximum, missing };
  }
  const any = meeting.length > 0;
  const truth = any ? child.none !== true : covered ? child.none === true : undefined;
  return { truth, meeting: child.none === true ? [] : meeting, matching: meeting.length };
}

function windowCovered(condition: SetCondition, records: readonly unknown[]): boolean {
  const child = condition.child!;
  const member = child.coverage?.retained_from;
  if (member === undefined || records.length === 0) return false;
  const dates = records.map((record) => orderedReading(compareModes.date, memberValue(record, child.records, member)));
  if (dates.some((value) => value === undefined)) return false;
  const oldest = dates.reduce<number>((oldest, value) => Math.min(oldest, value!), Number.POSITIVE_INFINITY);
  const bounded = (conditions: readonly SetCondition[]): boolean => conditions.some((entry) => entry.branches !== undefined ? entry.branches.every(bounded) : entry.member === member && (entry.tests ?? []).some((test) => planningConfig.where.operators[test.operator as keyof typeof planningConfig.where.operators]?.primitive === "greater" && typeof test.operand === "string" && (orderedReading(compareModes.date, test.operand) ?? Number.NEGATIVE_INFINITY) >= oldest));
  return bounded(child.where);
}
