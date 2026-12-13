import { KEYS, canonicalJson, executionConfig, interleave, type IdentitySource, type JsonValue } from "@spotultra/server-core";
import { type Plan, type PlanStep, type SetCondition, normalized } from "../planning/execution-contract.js";
import { runsConfig } from "./config.js";
import { executionWorkBudget } from "./execution-interruption.js";
import { RunStop } from "./run-errors.js";
import type { Fits, GoneParent, ListRead, NestedSelectionProgress, OuterRecord, RunItem, Selection, UnverifiedLookup } from "./types.js";
import { lookupCandidates, memberValues, recordIdentity, recordName, sentRecordIdentity, type Narrowing } from "./match.js";
import type { RunLists } from "./execution-lists.js";
import type { Matching } from "./selection-evidence.js";
import type { MemberValue } from "./values.js";
import type { KnownValues } from "./execution-inputs.js";
import { ambiguousConditionExplanation } from "./selection-explanation.js";

const { codes, limits, texts } = runsConfig;
const stops = codes.stop_reasons;
const signInCodes: readonly string[] = [executionConfig.codes.delegated_identity_unavailable];
const pausing: readonly string[] = [limits.paused_reason, ...signInCodes];

export interface NestedContext extends RunItem {
  readonly outer: OuterRecord;
  readonly conditionValues: Map<string, JsonValue | undefined>;
  readonly unverified: UnverifiedLookup[];
}

export type { Matching } from "./selection-evidence.js";

interface NestedSelectionActions {
  readonly advance: () => void;
  readonly missed: (step: PlanStep, context: NestedContext) => boolean;
  readonly resolveConditions: (inner: string, context: NestedContext) => Promise<boolean>;
  readonly lookup: (step: PlanStep, source: IdentitySource, context: NestedContext) => Promise<ListRead>;
  readonly heldRead: (holder: string, context: NestedContext) => ListRead;
  readonly parentGone: (error: unknown, parent: GoneParent, list: string) => boolean;
  readonly matching: (step: PlanStep, source: IdentitySource, read: ListRead, given: readonly SetCondition[] | undefined, index: number, context: NestedContext) => Promise<Matching>;
  readonly accept: (read: ListRead, owner: OuterRecord, matched: Matching) => void;
}

export async function traverseNestedSelection(inner: string, outer: string, step: PlanStep, source: IdentitySource, outerSource: IdentitySource, selected: Selection, progress: Pick<NestedSelectionProgress, "cursor" | "unverified">, signal: AbortSignal, actions: NestedSelectionActions): Promise<void> {
  for (; progress.cursor < selected.records.length; actions.advance()) {
    executionWorkBudget(signal);
    const index = progress.cursor;
    const record = selected.records[index];
    const parent = selected.owners?.[index];
    const name = selected.names[index] ?? "";
    const owner: OuterRecord = { ref: outer, record, identity: selected.identities[index]!, name: parent ? interleave(texts.nested_item, [name, parent.name]) : name, ...(parent ? { outer: parent } : {}) };
    const context: NestedContext = { index, name: owner.name, setRef: inner, outer: owner, steps: new Map(), conditionValues: new Map(), unverified: progress.unverified };
    if (actions.missed(step, context) || !await actions.resolveConditions(inner, context)) continue;
    let read: ListRead;
    try { read = step.held === undefined ? await actions.lookup(step, source, context) : actions.heldRead(step.held, context); }
    catch (error) {
      if (actions.parentGone(error, { record: owner.record, name: owner.name, id: owner.identity }, source[KEYS.collection])) continue;
      if (error instanceof RunStop && error.outcome !== undefined && !pausing.includes(error.reason)) throw new RunStop(error.reason, interleave(texts.nested_read_stopped, [source[KEYS.collection], outerSource[KEYS.collection], owner.name]) + error.detail, undefined, error.outcome, error.facts);
      throw error;
    }
    const matched = await actions.matching(step, source, read, undefined, index, context);
    actions.accept(read, owner, matched);
  }
}

export function relateSelections(relation: NonNullable<NonNullable<Plan["set"]>["relations"]>[number], selected: Selection | undefined, parents: Selection | undefined, sourceRef: (ref: string) => string): Selection {
  const { parent, child } = relation;
  const unresolved = (pair?: { readonly parent: string; readonly child: string }): RunStop => new RunStop(stops.relationship_unresolved, interleave(texts.relationship_unresolved, [parent, child, pair === undefined ? "" : interleave(texts.relationship_pair, [pair.parent, pair.child])]), undefined, undefined, { parent, child, ...(pair === undefined ? {} : { pair }) });
  if (selected === undefined || parents === undefined) throw unresolved();
  const ownerValues = (owner: OuterRecord | undefined): Map<string, JsonValue> => {
    const values = new Map<string, JsonValue>();
    for (let at = owner; at; at = at.outer) values.set(sourceRef(at.ref), at.identity);
    return values;
  };
  const parentRefs = new Set((parents.owners ?? []).flatMap((owner) => [...ownerValues(owner).keys()]));
  const childRefs = new Set((selected.owners ?? []).flatMap((owner) => [...ownerValues(owner).keys()]));
  const common = [...parentRefs].filter((ref) => childRefs.has(ref)).sort();
  const scopeKey = (selection: Selection, index: number): string => {
    const values = ownerValues(selection.owners?.[index]);
    return canonicalJson(common.map((ref) => [ref, values.get(ref) ?? null]));
  };
  const grouped = (selection: Selection, indices: readonly number[]): Map<string, number[]> => {
    const groups = new Map<string, number[]>();
    for (const index of indices) {
      const key = scopeKey(selection, index);
      const group = groups.get(key) ?? [];
      group.push(index);
      groups.set(key, group);
    }
    return groups;
  };
  const records: unknown[] = [];
  const identities: JsonValue[] = [];
  const names: string[] = [];
  const owners: OuterRecord[] = [];
  const seen = new Set<string>();
  const append = (outer: number, inner: number): void => {
    const key = canonicalJson([outer, inner]);
    if (seen.has(key)) return;
    seen.add(key);
    records.push(selected!.records[inner]);
    identities.push(selected!.identities[inner]!);
    names.push(selected!.names[inner] ?? "");
    owners.push({ ref: parent, record: parents.records[outer], identity: parents.identities[outer]!, name: parents.names[outer] ?? "", ...(parents.owners?.[outer] === undefined ? {} : { outer: parents.owners[outer] }) });
  };
  if (relation.pairs === undefined) {
    const children = grouped(selected, [...selected.records.keys()]);
    for (const outer of parents.records.keys()) for (const inner of children.get(scopeKey(parents, outer)) ?? []) append(outer, inner);
  } else {
    const endpoints = (selection: Selection, value: string): Map<string, number[]> => {
      const exact = selection.identities.flatMap((identity, index) => String(identity) === value ? [index] : []);
      return grouped(selection, exact.length ? exact : selection.names.flatMap((name, index) => normalized(name) === normalized(value) ? [index] : []));
    };
    for (const pair of relation.pairs) {
      const left = endpoints(parents, pair.parent);
      const right = endpoints(selected, pair.child);
      if (!left.size || left.size !== right.size) throw unresolved(pair);
      for (const [key, outer] of left) {
        const inner = right.get(key);
        if (outer.length !== 1 || inner?.length !== 1) throw unresolved(pair);
        append(outer[0]!, inner[0]!);
      }
    }
  }
  return { ...selected, records, identities, names, owners };
}

interface ChildSelectionActions {
  readonly advance: () => void;
  readonly values: (record: unknown) => Promise<{ readonly entries: MemberValue[]; readonly values: Record<string, unknown> }>;
  readonly readList: RunLists["readList"];
  readonly parentGone: (error: unknown, parent: GoneParent, list: string) => boolean;
  readonly denied: (error: unknown, record: { name: string; id: JsonValue }) => boolean;
  readonly accept: (record: unknown, read: ListRead) => void;
}

export async function traverseChildSelection(records: readonly unknown[], source: IdentitySource, step: PlanStep, list: NonNullable<PlanStep["list"]>, condition: SetCondition, collection: string, progress: { readonly cursor: number }, signal: AbortSignal, actions: ChildSelectionActions): Promise<void> {
  const child = condition.child!;
  for (; progress.cursor < records.length; actions.advance()) {
    executionWorkBudget(signal);
    const record = records[progress.cursor];
    const { entries, values } = await actions.values(record);
    let read: ListRead;
    try { read = await actions.readList(step.operation, list[KEYS.records], list[KEYS.paging], values, entries); }
    catch (error) {
      const name = recordName(record, source);
      const id = recordIdentity(record, source) ?? null;
      if (actions.parentGone(error, { record, name, id }, collection) || child.count === undefined && child.latest === undefined && actions.denied(error, { name, id })) continue;
      if (error instanceof RunStop && error.outcome !== undefined && !pausing.includes(error.reason)) {
        throw new RunStop(error.reason, interleave(texts.child_read_stopped, [collection, source[KEYS.collection], name, String(id), error.detail]), undefined, error.outcome, { ...error.facts, list: collection, parent: { name, id } });
      }
      throw error;
    }
    actions.accept(record, read);
  }
}

export type KnownForRecord = KnownValues | undefined;

interface RecordTargetActions {
  readonly advance: () => void;
  readonly known: (record: unknown) => KnownForRecord;
  readonly values: (record: unknown, known: KnownForRecord) => ReturnType<ChildSelectionActions["values"]>;
  readonly read: (entries: readonly MemberValue[], known: KnownForRecord, fits: Fits) => Promise<ListRead>;
  readonly incomplete: (collection: string, read: ListRead) => RunStop;
  readonly denied: ChildSelectionActions["denied"];
  readonly narrowing: () => Promise<Map<string, Narrowing>>;
  readonly target: (record: unknown, value: JsonValue) => void;
}

export async function traverseRecordTargets(source: IdentitySource, records: readonly unknown[], condition: SetCondition, step: PlanStep, resource: IdentitySource, progress: { readonly cursor: number }, signal: AbortSignal, nested: boolean, actions: RecordTargetActions): Promise<void> {
  for (; progress.cursor < records.length; actions.advance()) {
    executionWorkBudget(signal);
    const record = records[progress.cursor];
    if (memberValues(record, source[KEYS.records], condition.member).every((value) => value === undefined || value === null)) continue;
    const known = actions.known(record);
    const { entries } = await actions.values(record, known);
    const narrowing = await actions.narrowing();
    const fitting = (records: readonly unknown[]): readonly unknown[] => lookupCandidates(records, resource, step.condition_match ?? {}, narrowing, []);
    let read: ListRead;
    try {
      read = await actions.read(entries, known, (records) => fitting(records).length > 0);
      if (nested && !read.complete) throw actions.incomplete(resource[KEYS.collection], read);
    } catch (error) {
      if (actions.denied(error, { name: recordName(record, source), id: recordIdentity(record, source) ?? null })) continue;
      throw error;
    }
    const candidates = fitting(read.records);
    if (candidates.length === 0 && !read.complete) throw actions.incomplete(resource[KEYS.collection], read);
    if (candidates.length === 0) continue;
    if (candidates.length > 1 || !read.complete) {
      throw new RunStop(stops.record_condition_ambiguous, ambiguousConditionExplanation(recordName(record, source), resource, candidates));
    }
    actions.target(record, sentRecordIdentity(candidates[0], resource) ?? null);
  }
}
