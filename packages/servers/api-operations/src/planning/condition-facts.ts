import { KEYS, compareModes, isGapResource, memberName, sameNameKey, shortMember, shared, type IdentitySource, type ListCondition, type ListEntry } from "@spotultra/server-core";
import type { SetCondition } from "./types.js";
import { fragmentOperatorsFor } from "./comparison-primitives.js";
import { planningConfig } from "./config.js";

const { refs } = planningConfig;

export function conditionKey(list: ListEntry, condition: ListCondition): string {
  return condition[KEYS.child]?.[KEYS.operation] ?? shortMember(list[KEYS.records], condition[KEYS.member]);
}

export function namesCondition(list: ListEntry, condition: ListCondition, name: string): boolean {
  const stated = sameNameKey(name);
  return sameNameKey(conditionKey(list, condition)) === stated || sameNameKey(condition[KEYS.member]) === stated;
}

function ownIdentity(list: ListEntry, offered: readonly ListCondition[]): readonly ListCondition[] {
  const key = list[KEYS.key];
  const members = list[KEYS.own_id] ?? (key?.length === 1 ? key : []);
  return members.flatMap((member) => offered.filter((condition) => condition[KEYS.child] === undefined && condition[KEYS.member] === member));
}

export function statedConditions(list: ListEntry | undefined, offered: readonly ListCondition[], name: string): readonly ListCondition[] {
  if (list === undefined) return [];
  const own = ownIdentity(list, offered);
  const keyed = offered.filter((condition) => sameNameKey(conditionKey(list, condition)) === sameNameKey(name));
  const named = keyed.length ? keyed : offered.filter((condition) => namesCondition(list, condition, name));
  if (list[KEYS.key] === null && named.some((condition) => own.includes(condition))) return own;
  if (named.length > 0) return named;
  return sameNameKey(name) === refs.own_identity ? own : own.filter((condition) => sameNameKey(condition[KEYS.member].split(shared.addresses.member_separator).at(-1)!) === sameNameKey(name));
}

export function conditionNames(list: ListEntry): string[] {
  const names = list[KEYS.conditions].flatMap((condition) => [conditionKey(list, condition), condition[KEYS.member]]);
  return ownIdentity(list, list[KEYS.conditions]).length === 0 ? names : [...names, refs.own_identity];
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

export function listedResource(condition: ListCondition, source: IdentitySource): IdentitySource | undefined {
  const resource = condition[KEYS.resource];
  return condition[KEYS.compare] === compareModes.identity && resource !== undefined && !isGapResource(resource) && resource[KEYS.operation] === source[KEYS.operation] && resource[KEYS.records] === source[KEYS.records] ? resource : undefined;
}

export function arrayOf(list: ListEntry, condition: SetCondition): string | undefined {
  const short = shortMember(list[KEYS.records], condition.member);
  const at = short.indexOf(shared.addresses.array_suffix);
  return at < 0 ? undefined : short.slice(0, at + shared.addresses.array_suffix.length);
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
