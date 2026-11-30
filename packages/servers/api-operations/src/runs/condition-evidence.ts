import { shortMember, type JsonValue, type JsonObject } from "@spotultra/server-core";
import { conditionLeaves, conditionMembers } from "../planning/where.js";
import type { SetCondition } from "../planning/index.js";
import { suppliedMember, memberValue } from "./match.js";

export function evidenceMembers(conditions: readonly SetCondition[]): string[] {
  return conditionLeaves(conditions).filter((condition) => condition.child === undefined).flatMap(conditionMembers);
}

export function fallbackEvidence(record: unknown, records: string, conditions: readonly SetCondition[]): JsonObject[] {
  return conditionLeaves(conditions).flatMap((condition) => {
    if (condition.coalesce === undefined) return [];
    const selected = suppliedMember(record, records, condition);
    return [{ fields: condition.coalesce.map((field) => shortMember(records, field)), supplied_by: selected === undefined ? null : shortMember(records, selected), value: selected === undefined ? null : memberValue(record, records, selected) as JsonValue }];
  });
}
