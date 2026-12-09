import { KEYS, compareModes, shortMember, type IdentitySource } from "@spotultra/server-core";
import { excludesValues, fragmentSays, normalized, type PlanStep, type SetCondition } from "../planning/index.js";
import { conditionLeaves } from "../planning/where.js";
import { carried, satisfies, memberValues } from "./match.js";
import type { ListRead, Selection, UnverifiedLookup } from "./types.js";

export interface Matching {
  readonly unverified?: readonly UnverifiedLookup[];
  readonly records: readonly unknown[];
  readonly where: readonly SetCondition[];
  readonly undecided: readonly string[];
  readonly excluded?: Selection["excluded"];
}

export interface ObservedCondition {
  readonly member: string;
  readonly value: unknown;
  readonly values: readonly string[];
  readonly holding: readonly string[];
  readonly containing: number;
  readonly fragments: boolean;
}

export function observedConditions(step: PlanStep, source: IdentitySource, read: ListRead, where: readonly SetCondition[]): readonly ObservedCondition[] {
  return where.filter((condition) => condition.value !== undefined || fragmentSays(condition) !== undefined).map((condition) => {
    const values = [...new Set(read.records.flatMap((record) => memberValues(record, source[KEYS.records], condition.member)).filter((value) => value !== undefined && value !== null).map(String))];
    const member = shortMember(source[KEYS.records], condition.member);
    const plain = typeof condition.value === "string" && condition.compare === compareModes.value && condition.tests === undefined ? normalized(condition.value) : "";
    const holding = plain.length ? values.filter((value) => normalized(value).includes(plain)) : [];
    const fragments = step.list?.[KEYS.conditions].find((entry) => entry[KEYS.member] === condition.member)?.[KEYS.basis] === undefined;
    const containing = holding.length ? read.records.filter((record) => memberValues(record, source[KEYS.records], condition.member).some((value) => typeof value === "string" && normalized(value).includes(plain))).length : 0;
    return { member, value: condition.value, values, holding, containing, fragments };
  });
}

export interface UnmatchedCondition {
  readonly collection: string;
  readonly member: string;
  readonly fragments: boolean;
  readonly unmatched: readonly string[];
  readonly excluded: boolean;
  readonly otherConditions: boolean;
  readonly meeting: number;
  readonly values: readonly string[];
}

export function* unmatchedConditions(source: IdentitySource, read: ListRead, where: readonly SetCondition[]): Generator<UnmatchedCondition> {
  for (const condition of conditionLeaves(where)) {
    const stated = (condition.alternatives?.of ?? []).filter((alternative) => (alternative.value !== undefined || fragmentSays(alternative) !== undefined) && alternative.compare !== compareModes.fixed_values);
    const missing = stated.filter((alternative) => !read.records.some((record) => carried(record, source[KEYS.records], condition.coalesce === undefined ? alternative : { ...alternative, coalesce: condition.coalesce })));
    const groups = [
      { unmatched: missing.flatMap((alternative) => fragmentSays(alternative) ?? []), fragments: true },
      { unmatched: missing.filter((alternative) => fragmentSays(alternative) === undefined).map((alternative) => JSON.stringify(alternative.value)), fragments: false },
    ];
    const member = shortMember(source[KEYS.records], condition.member);
    for (const group of groups.filter((entry) => entry.unmatched.length)) {
      const excluded = excludesValues(condition.alternatives?.operator);
      const local = (entry: SetCondition): boolean => entry !== condition && entry.resource_step === undefined && !(entry.alternatives?.of ?? []).some((alternative) => alternative.resource_step !== undefined);
      const others = excluded ? where.filter(local) : [];
      const meeting = excluded ? read.records.filter((record) => satisfies(record, source[KEYS.records], others, new Map())) : [];
      const valuesOf = (records: readonly unknown[]): string[] => records.flatMap((record) => memberValues(record, source[KEYS.records], condition.member)).filter((value) => value !== undefined && value !== null).map(String);
      const values = excluded ? [...new Set([...valuesOf(meeting), ...valuesOf(read.records)])] : [];
      yield { collection: source[KEYS.collection], member, ...group, excluded, otherConditions: where.length > 1, meeting: meeting.length, values };
    }
  }
}
