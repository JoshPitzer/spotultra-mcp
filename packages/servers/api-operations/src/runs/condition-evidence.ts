import { shortMember, type JsonValue, type JsonObject } from "@spotultra/server-core";
import { conditionLeaves, conditionMembers, type SetCondition } from "../planning/execution-contract.js";
import { suppliedMember, memberValue } from "./match.js";
import { runsConfig } from "./config.js";

const { sections } = runsConfig.members;

export function evidenceMembers(conditions: readonly SetCondition[]): string[] {
  return conditionLeaves(conditions).filter((condition) => condition.child === undefined).flatMap(conditionMembers);
}

export function fallbackEvidence(record: unknown, records: string, conditions: readonly SetCondition[]): JsonObject[] {
  return conditionLeaves(conditions).flatMap((condition) => {
    if (condition.coalesce === undefined) return [];
    const selected = suppliedMember(record, records, condition);
    return [{ [sections.condition_fields]: condition.coalesce.map((field) => shortMember(records, field)), [sections.supplied_by]: selected === undefined ? null : shortMember(records, selected), [sections.value]: selected === undefined ? null : memberValue(record, records, selected) as JsonValue }];
  });
}
