import { ref, type StepContext } from "./step-context.js";
import { KEYS, compareModes, isGapResource, isObject, memberName, readPath, requestAddress, shortMember, sourcesConfig, type IdentitySource, type JsonObject, type JsonValue, type ListCondition, type ListEntry, type MatchFilter, type ValueMember } from "@spotultra/server-core";
import { roles } from "./codes.js";
import { planningConfig } from "./config.js";
import type { InputState, PlanInput, PlanStep, SetCondition } from "./types.js";
import { fragmentOperatorsFor } from "./where.js";
import type { PlannedSet, OfferedValues } from "./build-types.js";

const { refs } = planningConfig;

export function enclosingAddress(address: string, separator: string): string {
  const end = address.lastIndexOf(separator);
  return end < 0 ? "" : address.slice(0, end + separator.length);
}

export function containerOf(address: string): string {
  const enclosing = enclosingAddress(address, sourcesConfig.addresses.member_separator);
  const section = requestAddress(address)?.section;
  return enclosing.length > 0 || section === undefined ? enclosing : section + sourcesConfig.addresses.separator;
}

export function listedValues(values: readonly JsonValue[]): OfferedValues {
  return { current: values, view: { values: [...values] } };
}

export function elementValue(element: JsonObject, path: string): JsonValue | undefined {
  if (Object.hasOwn(element, path)) return element[path];
  const at = path.indexOf(refs.element_list_marker);
  if (at < 0) return readPath(element, path.split(refs.member_separator)) as JsonValue | undefined;
  const inner = readPath(element, path.slice(0, at).split(refs.member_separator));
  if (!Array.isArray(inner)) return undefined;
  const values = inner.map((entry) => (isObject(entry) ? elementValue(entry, path.slice(at + refs.element_list_marker.length)) : undefined));
  return values.every((value) => value === undefined) ? undefined : values.map((value) => value ?? null);
}

export function elementKey(name: string): string {
  return name.split(refs.member_separator)[0]!.split(refs.array_marker)[0]!;
}

export function leaves(value: JsonValue): JsonValue[] {
  return Array.isArray(value) ? value.flatMap(leaves) : [value];
}

export function reshaped(value: JsonValue, mapped: JsonValue[]): JsonValue {
  return Array.isArray(value) ? value.map((entry) => reshaped(entry, mapped)) : mapped.shift()!;
}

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

export function filterText(filter: MatchFilter, source: IdentitySource, match: Readonly<Record<string, JsonValue>> | undefined): string | undefined {
  const pairs = Object.entries(match ?? {});
  if (!pairs.length || pairs.some(([, value]) => typeof value !== "string")) return undefined;
  return pairs.map(([member, value]) => shortMember(source[KEYS.records], member) + filter[KEYS.between] + filter[KEYS.escape].reduce((text, entry) => text.split(entry[KEYS.text]).join(entry[KEYS.as]), value as string) + filter[KEYS.after]).join(filter[KEYS.join]);
}

export function conditionName(condition: ListCondition): string {
  return memberName(condition[KEYS.member]);
}

export function readPrerequisites(steps: readonly PlanStep[], roots: readonly string[]): ReadonlySet<string> {
  const byKey = new Map(steps.map((step) => [step.key, step]));
  const reads = new Set<string>();
  const visit = (key: string): void => {
    const step = byKey.get(key);
    if (!step || step.role === roles.goal || reads.has(key)) return;
    reads.add(key);
    for (const before of step.after) visit(before);
  };
  for (const root of roots) visit(root);
  return reads;
}

export function goalsBefore(steps: readonly PlanStep[], key: string): string[] {
  const found = new Set<string>();
  const seen = new Set<string>();
  const visit = (current: string): void => {
    if (seen.has(current)) return;
    seen.add(current);
    for (const before of steps.find((step) => step.key === current)?.after ?? []) {
      if (steps.find((step) => step.key === before)?.role === roles.goal) found.add(before);
      else visit(before);
    }
  };
  visit(key);
  return [...found];
}

export function baseInput(context: StepContext, member: ValueMember, required: boolean, state: InputState, extra: Partial<PlanInput> = {}): PlanInput {
    const deprecated = context.form.deprecated?.(member[KEYS.member]);
    return { ref: ref(context.key, member[KEYS.member]), step: context.key, member: member[KEYS.member], kind: member[KEYS.kind], required, state, ...(deprecated === undefined ? {} : { deprecated }), ...extra };
  }

export function comparisonsCompatible(left: ListCondition, right: ListCondition): boolean {
    if (left[KEYS.compare] !== right[KEYS.compare]) return false;
    const a = left.comparison;
    const b = right.comparison;
    return a !== undefined && b !== undefined && a.quantity === b.quantity && a.unit === b.unit && a.semantics === b.semantics && a.precision === b.precision;
  }

export function selectionRecordMembers(set: PlannedSet): string[] {
    if (set.source === undefined) return [...planningConfig.content.file_set.members];
    const name = set.source[KEYS.name];
    return [...new Set([...set.source[KEYS.match_on], ...(name === null ? [] : [name]), ...(set.list?.[KEYS.show] ?? [])])];
  }

export function selectionShortMember(set: PlannedSet, member: string): string {
    return set.source === undefined ? member : shortMember(set.source[KEYS.records], member);
  }

export function levelsOf(member: string, marker: string): number {
    return member.split(marker).length - 1;
  }
