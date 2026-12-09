import { KEYS, compareModes, isGapResource, memberName, shortMember, sourcesConfig, type ListCondition, type ListEntry } from "@spotultra/server-core";
import type { SetCondition } from "./types.js";
import { fragmentOperatorsFor } from "./comparison-primitives.js";

export function conditionKey(list: ListEntry, condition: ListCondition): string {
  return condition[KEYS.child]?.[KEYS.operation] ?? shortMember(list[KEYS.records], condition[KEYS.member]);
}

export function inChildList(condition: ListCondition): boolean {
  return condition[KEYS.compare] !== compareModes.identity && condition[KEYS.compare] !== compareModes.child_list;
}

export function fragmentOperators(condition: ListCondition): readonly string[] {
  return condition[KEYS.basis] === undefined ? fragmentOperatorsFor(condition[KEYS.compare]) : [];
}

export function perRecord(condition: ListCondition): boolean {
  const resource = condition[KEYS.resource];
  return resource !== undefined && !isGapResource(resource) && (resource[KEYS.context] ?? []).some((binding) => binding[KEYS.from_member] !== undefined);
}

export function arrayOf(list: ListEntry, condition: SetCondition): string | undefined {
  const short = shortMember(list[KEYS.records], condition.member);
  const at = short.indexOf(sourcesConfig.addresses.array_marker);
  return at < 0 ? undefined : short.slice(0, at + sourcesConfig.addresses.array_marker.length);
}

export function resourceSteps(condition: SetCondition): string[] {
  return [condition, ...condition.alternatives?.of ?? []].flatMap((entry) => entry.resource_step === undefined ? [] : [entry.resource_step]);
}

export function conditionName(condition: ListCondition): string {
  return memberName(condition[KEYS.member]);
}

export function comparisonsCompatible(left: ListCondition, right: ListCondition): boolean {
    if (left[KEYS.compare] !== right[KEYS.compare]) return false;
    const a = left.comparison;
    const b = right.comparison;
    return a !== undefined && b !== undefined && a.quantity === b.quantity && a.unit === b.unit && a.semantics === b.semantics && a.precision === b.precision;
  }
