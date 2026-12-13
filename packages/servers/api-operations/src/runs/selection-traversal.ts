import { canonicalJson, KEYS, executionConfig, type IdentitySource, type JsonValue, type JsonObject } from "@spotultra/server-core";
import { bindings, conditionLeaves, conditionMembers, absentOnly, type PlanStep, type SetCondition } from "../planning/execution-contract.js";
import type { SelectionTraversalCapability, RunSelectionState } from "./state.js";
import type { RunnerDependencies } from "./runner-types.js";
import type { RunInputs } from "./execution-inputs.js";
import type { RunLists } from "./execution-lists.js";
import type { RunSelectionLookup } from "./selection-lookup.js";
import type { GoneParent, NestedSelectionProgress, OuterRecord, ChildMatchProgress, RecordConditionProgress, Excluded, ListRead, Selection } from "./types.js";
import { traverseNestedSelection, traverseChildSelection, traverseRecordTargets, type NestedContext, type KnownForRecord } from "./selection-relations.js";
import type { Matching } from "./selection-evidence.js";
import { executionInput, executionFailedRecord, executionTracksRecordSelection } from "./execution-facts.js";
import { sourceRef, planStep, recordDependent, resultItem, goneBefore, markGone } from "./run-facts.js";
import { lookupCandidates, recordName, recordIdentity, recordShow, sentIdentity } from "./match.js";
import { evaluateChildren } from "./child-selection.js";
import { evidenceMembers, fallbackEvidence } from "./condition-evidence.js";
import { RunStop } from "./run-errors.js";
import { runsConfig } from "./config.js";
import { listScopes } from "./codes.js";
import { incompleteSelectionRead, unreturnedSelectionMembers } from "./selection-questions.js";
import { membersNotReturnedExplanation, ambiguousConditionExplanation, goneParentExplanation, unreadableChildExplanation, nestedItemName, childCountExplanation } from "./selection-explanation.js";

const { codes, limits, members } = runsConfig;
const stops = codes.stop_reasons;
const errorMembers = members.error;
const invoked = executionConfig.invoke.statuses;
const signInCodes: readonly string[] = [executionConfig.codes.delegated_identity_unavailable];
const pausing: readonly string[] = [limits.paused_reason, ...signInCodes];

interface TraversalActions {
  readonly matching: (step: PlanStep, source: IdentitySource, read: ListRead, given?: readonly SetCondition[], scope?: number, context?: NestedContext) => Promise<Matching>;
  readonly unmatchedValues: (source: IdentitySource, read: ListRead, where: readonly SetCondition[]) => void;
  readonly unreadable: (records: readonly unknown[], address: string, where: readonly SetCondition[]) => void;
  readonly waited: (step: PlanStep) => readonly string[];
  readonly selection: (step: PlanStep, source: IdentitySource, read: ListRead, found: Matching, callerScoped: boolean) => Selection;
}

export class RunSelectionTraversal {
  constructor(private readonly deps: { readonly corpus: Pick<RunnerDependencies["corpus"], "operation"> }, private readonly run: SelectionTraversalCapability, private readonly state: Pick<RunSelectionState, "remember">, private readonly signal: AbortSignal, private readonly inputs: Pick<RunInputs, "bound">, private readonly lists: Pick<RunLists, "readList">, private readonly lookups: Pick<RunSelectionLookup, "read" | "readEntries" | "recordValues" | "narrowing" | "constraints">, private readonly actions: TraversalActions) {}

  async nestedSelection(inner: string, outer: string): Promise<readonly OuterRecord[] | undefined> {
    const step = planStep(this.run, sourceRef(this.run, inner));
    const source = step?.source;
    const outerSource = planStep(this.run, sourceRef(this.run, outer))?.source;
    const selected = this.run.selections.get(outer);
    if (step === undefined || source === undefined || outerSource === undefined || selected === undefined) return undefined;
    const existing = this.run.selections.get(inner)?.owners;
    if (existing) return existing;
    const progress: NestedSelectionProgress = this.run.nestedSelection ??= {
      cursor: 0, unverified: [...selected.unverified ?? []], owners: [], reads: [], readFor: [], found: { records: [], where: [], undecided: [], excluded: [] },
    };
    const { owners, reads, readFor, found } = progress;
    await traverseNestedSelection(inner, outer, step, source, outerSource, selected, progress, this.signal, {
      advance: () => { progress.cursor += 1; },
      missed: (step, context) => this.actions.waited(step).some((key) => {
        const producer = resultItem(this.run, context, key);
        return producer !== undefined && (producer.withheld !== undefined || executionFailedRecord(this.run, producer));
      }),
      resolveConditions: (inner, context) => this.resolveNestedConditions(inner, context),
      lookup: (step, source, context) => this.lookups.read(step, source, context),
      heldRead: (holder, context) => this.heldRead(holder, context),
      parentGone: (error, parent, list) => this.parentGone(error, parent, list),
      matching: (step, source, read, given, index, context) => this.actions.matching(step, source, read, given, index, context),
      accept: (read, owner, matched) => {
        reads.push(read);
        readFor.push(owner);
        found.where = matched.where;
        for (const name of matched.undecided) found.undecided.push(name);
        for (const excluded of matched.excluded ?? []) found.excluded.push(excluded);
        for (const match of matched.records) { found.records.push(match); owners.push(owner); }
      },
    });
    const kin = reads.flatMap((read) => read.in_kind ?? []);
    const all: ListRead = { records: reads.flatMap((read) => read.records), complete: true, first_page_only: false, pages: reads.reduce((count, read) => count + read.pages, 0), ...(kin.length ? { in_kind: kin } : {}), parents: reads.flatMap((read, index) => read.records.map(() => ({ name: readFor[index]!.name, id: readFor[index]!.identity }))) };
    const excluded = new Map<string, Excluded & { names: string[] }>();
    for (const entry of found.excluded) {
      const key = canonicalJson([entry.member, entry.values, entry.taken, entry.reason]);
      const group = excluded.get(key) ?? { ...entry, names: [] };
      for (const name of entry.names) group.names.push(name);
      excluded.set(key, group);
    }
    const { excluded: _excluded, ...matched } = found;
    this.state.remember(inner, { owners, ...this.actions.selection(step, source, all, { ...matched, unverified: progress.unverified, ...(excluded.size ? { excluded: [...excluded.values()] } : {}) }, source[KEYS.scope] === listScopes.caller || outerSource[KEYS.scope] === listScopes.caller) });
    delete this.run.nestedSelection;
    return owners;
  }

  private async resolveNestedConditions(inner: string, context: NestedContext): Promise<boolean> {
    const binding = (executionInput(this.run, inner) ?? executionInput(this.run, sourceRef(this.run, inner)))?.binding;
    if (binding?.kind !== bindings.set) return true;
    for (const group of conditionLeaves(binding.where)) {
      for (const condition of group.alternatives?.of ?? [group]) {
        if (condition.resource_step === undefined || condition.token !== undefined) continue;
        const step = planStep(this.run, condition.resource_step);
        const resource = step?.source;
        if (step === undefined || resource === undefined) throw new RunStop(stops.child_list_unreadable, condition.ref);
        if (recordDependent(this.run, step.key)) continue;
        let matches: readonly unknown[];
        try {
          const narrowing = await this.lookups.narrowing(resource);
          const constraints = this.lookups.constraints(step, resource, context);
          const candidates = (records: readonly unknown[]): readonly unknown[] => lookupCandidates(records, resource, step.condition_match ?? {}, narrowing, constraints);
          const read = await this.lookups.read(step, resource, context, (records) => candidates(records).length > 0);
          if (!read.complete) throw incompleteSelectionRead(resource[KEYS.collection], read);
          matches = candidates(read.records);
        } catch (error) {
          if (this.deniedLookup(error, step.operation, context)) return false;
          throw error;
        }
        if (matches.length > 1) throw new RunStop(stops.record_condition_ambiguous, ambiguousConditionExplanation(context.name, resource, matches));
        context.conditionValues.set(step.key, matches.length ? sentIdentity(resource, (member) => this.inputs.bound(matches[0], resource[KEYS.records], member, step.key)) ?? null : undefined);
      }
    }
    return true;
  }

  private deniedLookup(error: unknown, operation: string, context?: NestedContext, record?: { name: string; id: JsonValue }): boolean {
    if (!context || !(error instanceof RunStop) || pausing.includes(error.reason)) return false;
    const status = error.outcome?.http_status ?? error.facts?.http_status;
    if (status !== codes.access_denied_status) return false;
    const owner = { name: context.outer.name, id: context.outer.identity };
    context.unverified.push({ owner, ...(record ? { record } : {}), operation, http_status: status });
    return true;
  }

  private parentGone(error: unknown, parent: GoneParent, list: string): boolean {
    const { name, id } = parent;
    const outcome = error instanceof RunStop ? error.outcome : undefined;
    if (outcome === undefined || outcome.status !== invoked.failed || !limits.parent_gone.http_statuses.includes(outcome.http_status ?? 0)) return false;
    const code = outcome.error?.[errorMembers.error_code] ?? outcome.error?.[errorMembers.code];
    if (goneBefore(this.run, parent, list)) return true;
    markGone(this.run, parent, list);
    this.run.gone.push({ name, id, list, ...(outcome.http_status === undefined ? {} : { http_status: outcome.http_status }), ...(typeof code === "string" ? { error_code: code } : {}) });
    this.run.notes.push(goneParentExplanation(name, list, outcome.http_status));
    return true;
  }

  async childMatches(source: IdentitySource, records: readonly unknown[], condition: SetCondition, key: string, context?: NestedContext): Promise<{ kept: unknown[]; undecided: unknown[] }> {
    const child = condition.child;
    const step = child === undefined ? undefined : planStep(this.run, child.step);
    const list = step?.list;
    if (child === undefined || step === undefined || list === undefined || list[KEYS.records] !== child.records) throw new RunStop(stops.child_list_unreadable, unreadableChildExplanation(condition.ref));
    const collection = this.deps.corpus.operation(step.operation)?.path ?? step.operation;
    const saved = executionTracksRecordSelection(this.run) ? this.run.childMatches ??= new Map() : undefined;
    const progress: ChildMatchProgress = saved?.get(key) ?? { cursor: 0, kept: [], undecided: [], seen: [], parents: [] };
    saved?.set(key, progress);
    const { kept, seen, parents } = progress;
    if (progress.reported === true) return { kept, undecided: progress.undecided };
    await traverseChildSelection(records, source, step, list, condition, collection, progress, this.signal, {
      advance: () => { progress.cursor += 1; },
      values: (record) => this.lookups.recordValues(step, source, record, context),
      readList: (operation, records, paging, values, entries) => this.lists.readList(operation, records, paging, values, entries),
      parentGone: (error, parent, list) => this.parentGone(error, parent, list),
      denied: (error, record) => this.deniedLookup(error, step.operation, context, record),
      accept: (record, read) => {
        const parent = { name: context ? nestedItemName(recordName(record, source), context.name) : recordName(record, source), id: recordIdentity(record, source) ?? null };
        for (const result of read.records) {
          seen.push(result);
          parents.push(parent);
        }
        this.actions.unmatchedValues({ ...source, records: child.records, collection }, read, child.where);
        const evaluated = evaluateChildren(condition, read.records, read.complete);
        this.actions.unreadable(child.latest === undefined ? read.records : evaluated.meeting, list[KEYS.records], child.where);
        const meeting = evaluated.meeting;
        if (record !== null && typeof record === "object") {
          const members = [...new Set([...list[KEYS.show], ...evidenceMembers(child.where), ...(child.distinct_by === undefined ? [] : [child.distinct_by]), ...(child.latest === undefined ? [] : [child.latest.member])])];
          this.run.matched.set(record, [...(this.run.matched.get(record) ?? []).filter((entry) => entry.condition_ref !== condition.ref), { condition_ref: condition.ref, list: step.name, count: evaluated.matching, records: meeting.slice(0, limits.max_matched_shown).map((candidate) => {
            const fallback = fallbackEvidence(candidate, list[KEYS.records], child.where);
            return { ...recordShow(candidate, list[KEYS.records], members), ...(fallback.length ? { coalesce: fallback } : {}) } as JsonObject;
          }),
            ...(evaluated.minimum === undefined ? {} : { says: childCountExplanation(evaluated.minimum, evaluated.maximum), lower_bound: evaluated.minimum, upper_bound: Number.isFinite(evaluated.maximum) ? evaluated.maximum! : null }),
            ...(child.distinct_by === undefined ? {} : { distinct_count: evaluated.minimum!, missing_values: evaluated.missing! }),
            ...(child.latest === undefined ? {} : { ordering: child.latest as unknown as JsonObject }),
            outcome: evaluated.truth === undefined ? "undetermined" : evaluated.truth ? "match" : "no_match",
          }]);
        }
        if (evaluated.truth === undefined && child.count === undefined && child.latest === undefined) throw incompleteSelectionRead(collection, read);
        if (evaluated.truth === undefined) progress.undecided.push(record);
        if (evaluated.truth === true) kept.push(record);
      },
    });
    const lacking = unreturnedSelectionMembers({ records: seen, complete: true, first_page_only: false, pages: 0 }, list[KEYS.records], conditionLeaves(child.where).filter((entry) => !absentOnly(entry)).flatMap(conditionMembers));
    const before = this.run.childReads.get(step.key);
    this.run.childReads.set(step.key, { step: step.key, reads: records.length + (before?.reads ?? 0), records_read: seen.length + (before?.records_read ?? 0), parents_read: records.length + (before?.parents_read ?? 0), parents_matched: kept.length + (before?.parents_matched ?? 0), records: [...before?.records ?? [], ...seen], parents: [...before?.parents ?? [], ...parents] });
    if (lacking.length) throw this.notReturned(collection, list[KEYS.records], lacking, seen.length);
    progress.reported = true;
    return { kept, undecided: progress.undecided };
  }

  async perRecordTargets(source: IdentitySource, records: readonly unknown[], condition: SetCondition, key: string, context?: NestedContext, known?: (record: unknown) => KnownForRecord): Promise<Map<unknown, JsonValue> | undefined> {
    const step = planStep(this.run, condition.resource_step!);
    const resource = step?.source;
    if (step === undefined || resource === undefined) return undefined;
    const saved = executionTracksRecordSelection(this.run) ? this.run.recordConditions ??= new Map() : undefined;
    const progress: RecordConditionProgress = saved?.get(key) ?? { cursor: 0, targets: new Map() };
    saved?.set(key, progress);
    const { targets } = progress;
    await traverseRecordTargets(source, records, condition, step, resource, progress, this.signal, context !== undefined, {
      advance: () => { progress.cursor += 1; },
      known: (record) => known?.(record),
      values: (record, values) => this.lookups.recordValues(step, source, record, context, values),
      read: (entries, values, fits) => this.lookups.readEntries(step, resource, entries, context, values, fits),
      incomplete: (collection, read) => incompleteSelectionRead(collection, read),
      denied: (error, record) => this.deniedLookup(error, step.operation, context, record),
      narrowing: () => this.lookups.narrowing(resource),
      target: (record, value) => { targets.set(record, value); },
    });
    return targets;
  }

  private heldRead(holder: string, context: NestedContext): ListRead {
    const records = resultItem(this.run, context, holder)?.steps.get(holder)?.held ?? [];
    return { records, complete: true, first_page_only: false, pages: 0 };
  }

  private notReturned(collection: string, records: string, members: readonly string[], read: number, rest = ""): RunStop {
    const { names, detail } = membersNotReturnedExplanation(collection, records, members, read, rest);
    return new RunStop(stops.member_not_returned, detail, undefined, undefined, { list: collection, members_not_returned: names, records_read: read });
  }
}
