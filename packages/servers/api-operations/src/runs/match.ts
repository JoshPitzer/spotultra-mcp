import { absentValue, orderedReading, fieldOperand } from "../planning/where.js";
import { absentOnly, excludesValues, sameReading, mapAllowedValue, normalized, sameName, testsMet, type OwnSource, type SetCondition } from "../planning/index.js";
import { KEYS, allMet, canonicalJson, collectionPath, compareModes, interleave, isArrayMember, readPath, recordMemberPath, sameNameKey, shortMember, valuesAt, type IdentitySource, type JsonValue, type ListEntry, type PathTest } from "@spotultra/server-core";
import { runsConfig } from "./config.js";
import type { Conversion, Excluded, Gone, Unreadable } from "./types.js";

export function excludedSays(entry: Excluded): string {
  const { limits, texts } = runsConfig;
  return interleave(entry.taken ? texts.requires_excluded : texts.excludes_excluded, [entry.member, JSON.stringify(entry.values)]) + entry.names.slice(0, limits.max_names).join(texts.list_separator) + interleave(texts.excluded_reason, [entry.reason]);
}

export function convertedSays(entry: Conversion): string {
  const names: Readonly<Record<string, string>> = runsConfig.texts.format_names;
  return interleave(runsConfig.texts.converted, [JSON.stringify(entry.read), names[entry.from] ?? entry.from, entry.ref, names[entry.to] ?? entry.to, JSON.stringify(entry.sent)]);
}

export function unreadableSays(entry: Unreadable): string {
  const { texts } = runsConfig;
  return interleave(texts.unreadable_values, [String(entry.count), String(entry.present), entry.member, texts.compared_as[entry.compare as "date" | "number"], JSON.stringify(entry.example)]);
}

export function goneSays(gone: readonly Gone[]): string {
  const { limits, texts } = runsConfig;
  return interleave(texts.parents_gone, [String(gone.length), gone.slice(0, limits.max_names).map((entry) => entry.name).join(texts.list_separator)]);
}

export function recordsOf(body: unknown, records: string): readonly unknown[] | undefined {
  const path = collectionPath(records);
  if (path === undefined) return undefined;
  const value = path.length === 0 ? body : readPath(body, path);
  return Array.isArray(value) ? value : undefined;
}

export function memberValue(record: unknown, records: string, member: string): unknown {
  const path = recordMemberPath(records, member);
  return path === undefined ? undefined : readPath(record, path);
}

export function memberValues(record: unknown, records: string, member: string): readonly unknown[] {
  const path = recordMemberPath(records, member);
  if (path === undefined) return [];
  return isArrayMember(member.slice(records.length)) ? valuesAt(record, path) : [readPath(record, path)];
}

type Keyed = Pick<IdentitySource, "records" | "identity"> & Partial<Pick<OwnSource, "key">>;

export function hasIdentity(identity: JsonValue | undefined): identity is Exclude<JsonValue, null> {
  return identity !== undefined && identity !== null;
}

function identityMembers(source: Keyed): readonly string[] {
  return source[KEYS.key] === undefined ? [source[KEYS.identity]] : source[KEYS.key] ?? [];
}

function identityOf(source: Keyed, read: (member: string) => unknown): JsonValue | undefined {
  if (source[KEYS.key] === null) return null;
  const values = identityMembers(source).map((member) => read(member) as JsonValue | undefined);
  if (values.length === 1) return values[0];
  return values.some(hasIdentity) ? values.map((value) => value ?? null) : null;
}

export function sentIdentity(source: Keyed & Partial<Pick<IdentitySource, "composed">>, read: (member: string) => unknown): JsonValue | undefined {
  const composed = source[KEYS.composed];
  if (composed === undefined) return identityOf(source, read);
  const parts = composed[KEYS.parts].map(read);
  return parts.some((part) => part === undefined || part === null) ? null : parts.join(composed[KEYS.separator]);
}

export function presentKey(value: unknown): string | undefined {
  return value === undefined || value === null || String(value).length === 0 ? undefined : normalized(String(value));
}

export function sameRecordKey(record: unknown, source: IdentitySource, stated: readonly string[] | null | undefined, copied: readonly string[]): string | undefined {
  const value = sentIdentity(source, (member) => memberValue(record, source[KEYS.records], member));
  if (stated === undefined) return presentKey(value);
  if (stated === null) return presentKey(value) === undefined ? undefined : canonicalJson([value, ...copied.map((member) => memberValue(record, source[KEYS.records], member) ?? null)]);
  const keys = stated.map((member) => presentKey(memberValue(record, source[KEYS.records], member)));
  return keys.every((key) => key !== undefined) ? canonicalJson(keys) : undefined;
}

export function recordIdentity(record: unknown, source: Keyed): JsonValue | undefined {
  return identityOf(source, (member) => memberValue(record, source[KEYS.records], member));
}

export function equalValue(recordValue: unknown, given: unknown): boolean {
  if (typeof recordValue === "string" && typeof given === "string") return sameName(recordValue, given);
  if (typeof recordValue === "string" && (typeof given === "number" || typeof given === "boolean")) return sameName(recordValue, String(given));
  return recordValue === given;
}

type Named = Pick<IdentitySource, "records" | "name" | "identity"> & Partial<Pick<IdentitySource, "match_on">> & Partial<Pick<OwnSource, "label">>;

export interface RecordNaming {
  readonly name: string;
  readonly member: string;
  readonly unnamed: boolean;
}

export function recordNaming(record: unknown, source: Named, selectedBy: readonly string[] = []): RecordNaming {
  const nameMember = source[KEYS.name];
  const members = [...(nameMember === null ? [] : [nameMember]), ...(source[KEYS.match_on] ?? []), ...selectedBy];
  const unnamed = (member: string): boolean => nameMember !== null && member !== nameMember;
  for (const member of members) {
    const value = memberValue(record, source[KEYS.records], member);
    if (typeof value === "string" && value.length > 0) return { name: value, member, unnamed: unnamed(member) };
  }
  const fallback = source.label ?? source[KEYS.identity];
  const value = memberValue(record, source[KEYS.records], fallback);
  const name = typeof value === "string" && value.length ? value : value === undefined || value === null ? runsConfig.texts.unnamed : JSON.stringify(value);
  return { name, member: fallback, unnamed: nameMember !== null };
}

export function recordName(record: unknown, source: Named, selectedBy: readonly string[] = []): string {
  return recordNaming(record, source, selectedBy).name;
}

function differing(source: IdentitySource, members: readonly string[], records: readonly unknown[]): readonly string[] {
  return members.filter((member) => new Set(records.map((record) => JSON.stringify(memberValue(record, source[KEYS.records], member) ?? null))).size > 1);
}

function empty(value: unknown): boolean {
  return value === undefined || value === null || value === "" || Array.isArray(value) && value.length === 0 || typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 0;
}

export function recordShow(record: unknown, records: string, members: readonly string[]): Readonly<Record<string, JsonValue>> {
  const shown: Record<string, JsonValue> = {};
  for (const member of members) {
    const value = memberValue(record, records, member);
    if (!empty(value)) shown[shortMember(records, member)] = value as JsonValue;
  }
  return shown;
}

export interface Shown {
  readonly show: Readonly<Record<string, JsonValue>>;
  readonly naming: RecordNaming;
}

export function shownRecords(list: ListEntry | undefined, source: IdentitySource, records: readonly unknown[], names: readonly string[], used: readonly string[]): readonly Shown[] {
  const telling = [...(source[KEYS.select_by] ?? []).map((entry) => entry[KEYS.member]), ...(list?.[KEYS.conditions] ?? []).filter((condition) => condition[KEYS.compare] === compareModes.fixed_values).map((condition) => condition[KEYS.member]), ...source[KEYS.match_on]];
  const peers = new Map<string, unknown[]>();
  records.forEach((record, index) => {
    const key = sameNameKey(names[index] ?? "");
    const group = peers.get(key) ?? [];
    group.push(record);
    peers.set(key, group);
  });
  const differences = new Map<string, readonly string[]>();
  for (const [key, group] of peers) if (group.length > 1) differences.set(key, differing(source, telling, group));
  return records.map((record, index) => {
    const naming = recordNaming(record, source, used);
    const members = [...new Set([...(list?.[KEYS.show] ?? []), ...used, ...(differences.get(sameNameKey(names[index] ?? "")) ?? []), ...(naming.unnamed ? source[KEYS.match_on] : [])])]
      .filter((member) => member !== source[KEYS.identity] && member !== naming.member);
    return { show: recordShow(record, source[KEYS.records], members), naming };
  });
}

export function kinComplete(read: { readonly in_kind?: readonly { readonly failures: readonly unknown[]; readonly incomplete: boolean; readonly skipped: number; readonly unavailable?: string }[] }): boolean {
  return (read.in_kind ?? []).every((report) => report.failures.length === 0 && !report.incomplete && report.skipped === 0 && report.unavailable === undefined);
}

export interface LookupSpec {
  readonly match?: Readonly<Record<string, JsonValue>>;
  readonly id?: string;
}

export interface Narrowing {
  readonly compare?: string;
  readonly values: readonly JsonValue[];
  readonly meanings?: Readonly<Record<string, readonly string[]>>;
}

export function lookupCandidates(records: readonly unknown[], source: IdentitySource, spec: LookupSpec, narrow: ReadonlyMap<string, Narrowing>, constraints: readonly { readonly member: string; readonly value: unknown }[], meanings?: Readonly<Record<string, readonly string[]>>, fit?: (value: unknown) => unknown): unknown[] {
  const found = matchingRecords(records, source, spec, narrow, constraints, meanings, fit);
  const id = spec.id;
  if (id === undefined || found.length <= 1) return found;
  const exact = found.filter((record) => { const identity = memberValue(record, source[KEYS.records], source[KEYS.identity]); return identity === id || sameScalar(identity, id); });
  return exact.length === 1 ? exact : found;
}

function sameScalar(identity: unknown, id: string): boolean {
  return (typeof identity === "number" || typeof identity === "boolean") && String(identity) === id;
}

function matchingRecords(records: readonly unknown[], source: IdentitySource, spec: LookupSpec, narrow: ReadonlyMap<string, Narrowing>, constraints: readonly { readonly member: string; readonly value: unknown }[], meanings?: Readonly<Record<string, readonly string[]>>, fit?: (value: unknown) => unknown): unknown[] {
  return records.filter((record) => {
    for (const constraint of constraints) if (!equalValue(memberValue(record, source[KEYS.records], constraint.member), constraint.value)) return false;
    const identity = memberValue(record, source[KEYS.records], source[KEYS.identity]);
    if (spec.id !== undefined && !equalValue(identity, spec.id) && !sameScalar(identity, spec.id) && !(fit !== undefined && equalValue(fit(identity), spec.id))) return false;
    for (const [member, given] of Object.entries(spec.match ?? {})) {
      const recordValue = memberValue(record, source[KEYS.records], member);
      const allowed = narrow.get(member);
      if (allowed?.compare !== undefined) {
        if (!sameReading(allowed.compare as "date", recordValue, given)) return false;
        continue;
      }
      if (allowed !== undefined) {
        if (recordValue !== (mapAllowedValue(given, allowed.values, allowed.meanings) ?? given)) return false;
        continue;
      }
      if (equalValue(recordValue, given)) continue;
      const meant = meanings === undefined ? undefined : Object.entries(meanings).find(([, names]) => typeof given === "string" && names.some((name) => sameName(name, given)))?.[0];
      if (meant !== undefined && String(memberValue(record, source[KEYS.records], source[KEYS.identity])) === meant) continue;
      return false;
    }
    return true;
  });
}

function decided(condition: SetCondition, resolved: ReadonlyMap<string, JsonValue | undefined>): boolean {
  return condition.value !== undefined || condition.tests !== undefined || condition.resource_step !== undefined && resolved.has(condition.resource_step);
}

function conditionTest(condition: SetCondition, resolved: ReadonlyMap<string, JsonValue | undefined>): (value: unknown) => boolean {
  if (condition.group !== undefined) {
    const tests = condition.group.of.map((entry) => {
      const test = conditionTest(entry, resolved);
      return excludesValues(entry.alternatives?.operator) ? (value: unknown) => !test(value) : test;
    });
    return (value) => condition.group!.operator === "all_of" ? tests.every((test) => test(value)) : tests.some((test) => test(value));
  }
  const of = condition.alternatives?.of;
  if (of === undefined) return singleTest(condition, resolved);
  const tests = of.map((alternative) => singleTest(alternative, resolved));
  return (value) => tests.some((test) => test(value));
}

export function carried(record: unknown, records: string, condition: SetCondition): boolean {
  const member = condition.coalesce === undefined ? condition.member : suppliedMember(record, records, condition);
  return (member === undefined ? [undefined] : memberValues(record, records, member)).some(conditionTest(condition, new Map()));
}

function singleTest(condition: SetCondition, resolved: ReadonlyMap<string, JsonValue | undefined>): (value: unknown) => boolean {
  if (condition.tests !== undefined) return testsMet(condition);
  if (condition.compare === compareModes.date || condition.compare === compareModes.number) return () => false;
  if (condition.compare === compareModes.fixed_values) return (value) => value === condition.value;
  if (condition.compare === compareModes.value) return (value) => equalValue(value, condition.value);
  const target = condition.resource_step === undefined ? condition.value : resolved.get(condition.resource_step);
  return (value) => target !== undefined && equalValue(value, target);
}

export type SelectionTruth = boolean | undefined;
export type ChildResults = ReadonlyMap<string, ReadonlyMap<unknown, SelectionTruth>>;

export function selectionTruth(record: unknown, records: string, conditions: readonly SetCondition[], resolved: ReadonlyMap<string, JsonValue | undefined>, children: ChildResults = new Map(), unavailable: ReadonlySet<string> = new Set()): SelectionTruth {
  const grouped = conditions.find((condition) => condition.branches !== undefined);
  if (grouped !== undefined) {
    const others = conditions.filter((condition) => condition !== grouped);
    const results = grouped.branches!.map((branch) => selectionTruth(record, records, [...others, ...branch], resolved, children, unavailable));
    return results.some((result) => result === true) ? true : results.every((result) => result === false) ? false : undefined;
  }
  const childResults = conditions.filter((condition) => condition.child !== undefined).map((condition) => children.get(condition.ref)?.get(record));
  const scalar = satisfiesLeaves(record, records, conditions.filter((condition) => condition.child === undefined && !unavailable.has(condition.member)), resolved);
  const unknown = conditions.some((condition) => unavailable.has(condition.member));
  return !scalar || childResults.some((result) => result === false) ? false : !unknown && childResults.every((result) => result === true) ? true : undefined;
}

export function satisfies(record: unknown, records: string, conditions: readonly SetCondition[], resolved: ReadonlyMap<string, JsonValue | undefined>): boolean {
  return selectionTruth(record, records, conditions, resolved) === true;
}

function satisfiesLeaves(record: unknown, records: string, conditions: readonly SetCondition[], resolved: ReadonlyMap<string, JsonValue | undefined>): boolean {
  const tests: PathTest[] = [];
  for (const condition of conditions) {
    const parts = recordMemberPath(records, condition.member);
    if (parts === undefined) return false;
    if ((condition.alternatives?.of ?? []).some((alternative) => !decided(alternative, resolved))) return false;
    const local = conditionWithValues(condition, record, records);
    if (condition.coalesce !== undefined) {
      const member = suppliedMember(record, records, condition);
      const value = member === undefined ? undefined : memberValue(record, records, member);
      const met = conditionTest(local, resolved)(value);
      if (excludesValues(local.alternatives?.operator) ? met : !met) return false;
      continue;
    }
    const entry = { parts, test: conditionTest(local, resolved) };
    if (excludesValues(condition.alternatives?.operator)) { if (allMet(record, [entry])) return false; continue; }
    if ((condition.tests !== undefined || condition.group !== undefined) && isArrayMember(condition.member.slice(records.length)) && entry.test(undefined)) {
      const present = valuesAt(record, parts).filter((value) => value !== undefined && value !== null && !(absentOnly(condition) && entry.test(value)));
      if (present.length === 0) continue;
      if (!present.some((value) => entry.test(value) && !absentOnly(condition))) return false;
      tests.push({ parts, test: (value) => value !== undefined && value !== null && entry.test(value) });
      continue;
    }
    tests.push(entry);
  }
  return allMet(record, tests);
}

export function suppliedMember(record: unknown, records: string, condition: SetCondition): string | undefined {
  return condition.coalesce?.find((member) => !absentValue(condition.compare, memberValue(record, records, member)));
}

function conditionWithValues(condition: SetCondition, record: unknown, records: string): SetCondition {
  const tests = condition.tests?.map((test) => {
    const field = fieldOperand(test.operand);
    if (field === undefined) return test;
    const value = orderedReading(condition.compare, memberValue(record, records, field));
    return { ...test, operand: value === undefined ? null : condition.compare === compareModes.date ? new Date(value).toISOString() : value };
  });
  const group = condition.group === undefined ? undefined : { ...condition.group, of: condition.group.of.map((entry) => conditionWithValues(entry, record, records)) };
  return { ...condition, ...(tests === undefined ? {} : { tests }), ...(group === undefined ? {} : { group }) };
}
