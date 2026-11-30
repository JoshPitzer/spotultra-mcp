import { KEYS, type ChildList, type ListEntry, type ComparisonSemantics } from "@spotultra/server-core";
import { planningConfig } from "./config.js";

const relationships: Readonly<Record<string, Partial<ChildList>>> = planningConfig.expressions.relationships;
const comparisons: Readonly<Record<string, Readonly<Record<string, ComparisonSemantics>>>> = planningConfig.expressions.comparisons;

export function relationshipSchema(child: ChildList): ChildList {
  return { ...relationships[child.operation], ...child };
}

export function listSchema(operation: string, list: ListEntry): ListEntry {
  return { ...list, conditions: list[KEYS.conditions].map((condition) => ({
    ...condition,
    ...(condition.child === undefined ? {} : { child: relationshipSchema(condition.child) }),
    ...(condition.comparison !== undefined || comparisons[operation]?.[condition.member] === undefined ? {} : { comparison: comparisons[operation]![condition.member]! }),
  })) };
}
