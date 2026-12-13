import { canonicalJson, KEYS, catalogConfig, compareModes, shortMember, type IdentitySource, type JsonValue } from "@spotultra/server-core";
import { bindings, conditionLeaves, conditionMembers, readable, type PlanStep, type SelectSpec, type SetCondition } from "../planning/execution-contract.js";
import type { SelectionMatchingCapability, RunSelectionState, RunItemView } from "./state.js";
import type { RunCatalog } from "./execution-catalog.js";
import type { RunSelectionLookup } from "./selection-lookup.js";
import type { ListRead, Excluded } from "./types.js";
import type { NestedContext, Matching } from "./selection-relations.js";
import { executionInput, executionGoals, executionAccepted } from "./execution-facts.js";
import { recordOrigin, planStep } from "./run-facts.js";
import { lookupCandidates, selectionTruth, recordName, suppliedMember, memberValues } from "./match.js";
import { chosen, RunTokens } from "./tokens.js";
import { RunStop } from "./run-errors.js";
import { runsConfig } from "./config.js";
import { incompleteSelectionRead } from "./selection-questions.js";
import { unmatchedConditions } from "./selection-evidence.js";
import { undecidedExplanation, unmatchedConditionExplanation, unreadableValuesExplanation } from "./selection-explanation.js";

const stops = runsConfig.codes.stop_reasons;
const effects = catalogConfig.effects;

interface MatchingTraversals {
  readonly childMatches: (source: IdentitySource, records: readonly unknown[], condition: SetCondition, key: string, context?: NestedContext) => Promise<{ kept: unknown[]; undecided: unknown[] }>;
  readonly perRecordTargets: (source: IdentitySource, records: readonly unknown[], condition: SetCondition, key: string, context?: NestedContext, known?: (record: unknown) => ReadonlyMap<string, JsonValue | undefined> | undefined) => Promise<Map<unknown, JsonValue> | undefined>;
}

export class RunSelectionMatching {
  constructor(private readonly run: SelectionMatchingCapability, private readonly state: Pick<RunSelectionState, "remember">, private readonly catalog: Pick<RunCatalog, "memberDocument" | "preparedForm">, private readonly lookups: Pick<RunSelectionLookup, "narrowing" | "constraints">, private readonly tokens: RunTokens, private readonly traversals: MatchingTraversals) {}

  async recordMatcher(step: PlanStep, source: IdentitySource, item?: RunItemView) {
    const served = step.serves === undefined ? undefined : executionInput(this.run, step.serves);
    const narrow = await this.lookups.narrowing(source);
    const constraints = this.lookups.constraints(step, source, item);
    const meanings = served === undefined ? undefined : this.catalog.memberDocument(served)?.[KEYS.meanings];
    const fit = served === undefined ? undefined : this.catalog.preparedForm(planStep(this.run, served.step)?.operation ?? "")?.fit;
    return (records: readonly unknown[], spec: Pick<SelectSpec, "match" | "id">) => lookupCandidates(records, source, spec, narrow, constraints, meanings,
      fit === undefined || served === undefined ? undefined : (value) => typeof value === "string" ? fit(served.member, value).value : value);
  }

  async matching(step: PlanStep, source: IdentitySource, read: ListRead, given?: readonly SetCondition[], scope?: number, context?: NestedContext): Promise<Matching> {
    const setInput = executionInput(this.run, step.key);
    const stated: readonly SetCondition[] = given ?? (setInput?.binding?.kind === bindings.set ? setInput.binding.where : []);
    const leaves = conditionLeaves(stated);
    const where = leaves.filter((condition) => condition.compare !== compareModes.child_list);
    const keyOf = (condition: SetCondition): string => canonicalJson([step.key, scope ?? null, condition.ref]);
    if (!read.complete) throw incompleteSelectionRead(source[KEYS.collection], read);
    const resolved = new Map(context?.conditionValues);
    for (const condition of where.flatMap((entry) => [entry, ...entry.alternatives?.of ?? []])) {
      if (condition.token !== undefined && condition.resource_step !== undefined) {
        const picked = this.tokens.token(condition.token, condition.ref, condition.resource_operation ?? "");
        resolved.set(condition.resource_step, picked.value);
        if (!this.run.selections.has(condition.resource_step)) this.state.remember(condition.resource_step, chosen(picked));
        continue;
      }
      if (condition.resource_step === undefined) continue;
      const selection = this.run.selections.get(condition.resource_step);
      if (selection !== undefined && !resolved.has(condition.resource_step)) resolved.set(condition.resource_step, selection.identities[0]!);
    }
    const unavailable = (record: unknown): ReadonlySet<string> => {
      const origin = recordOrigin(this.run, record);
      return new Set(origin === undefined ? [] : leaves.filter((condition) => condition.child === undefined && conditionMembers(condition).some((member) => !origin.members.has(member))).map((condition) => condition.member));
    };
    const unsupplied = (record: unknown): boolean => unavailable(record).size > 0;
    const grouped = stated.some((condition) => condition.branches !== undefined);
    const undecided = grouped ? [] : read.records.filter(unsupplied).map((record) => recordName(record, source));
    const order = this.run.plan.steps.map((step) => step.key);
    const pending = where.filter((entry) => entry.resource_step !== undefined && !resolved.has(entry.resource_step)).sort((left, right) => order.indexOf(left.resource_step!) - order.indexOf(right.resource_step!));
    let records = read.records.filter((record) => grouped || !unsupplied(record));
    const perRecord = new Map<unknown, Map<string, JsonValue | undefined>>();
    if (pending.length) {
      for (const condition of pending) {
        const eligible = records.filter((record) => selectionTruth(record, source[KEYS.records], stated, resolved, new Map(), new Set([...unavailable(record), ...pending.map((entry) => entry.member)])) !== false);
        const targets = await this.traversals.perRecordTargets(source, eligible, condition, keyOf(condition), context, (record) => perRecord.get(record));
        if (targets === undefined) continue;
        for (const [record, target] of targets) perRecord.set(record, new Map([...(perRecord.get(record) ?? resolved), [condition.resource_step!, target]]));
      }
    }
    const children = new Map<string, ReadonlyMap<unknown, boolean | undefined>>();
    for (const condition of leaves) if (condition.child !== undefined) {
      const outcome = await this.traversals.childMatches(source, records.filter((record) => selectionTruth(record, source[KEYS.records], stated, perRecord.get(record) ?? resolved, new Map(), unavailable(record)) !== false), condition, keyOf(condition), context);
      const kept = new Set(outcome.kept);
      const uncertain = new Set(outcome.undecided);
      children.set(condition.ref, new Map(read.records.map((record) => [record, uncertain.has(record) ? undefined : kept.has(record)])));
    }
    const truths = new Map(records.map((record) => [record, selectionTruth(record, source[KEYS.records], stated, perRecord.get(record) ?? resolved, children, unavailable(record))]));
    const unresolved = [...truths].filter(([, truth]) => truth === undefined).map(([record]) => recordName(record, source));
    undecided.push(...unresolved);
    records = records.filter((record) => truths.get(record) === true);
    if (unresolved.length && executionGoals(this.run).some((goal) => goal.effect === effects.write)) throw new RunStop(stops.child_list_unreadable, undecidedExplanation(undecided.length), undefined, undefined, { undecided });
    this.unreadable(read.records, source[KEYS.records], stated);
    for (const condition of leaves) {
      this.run.childMatches?.delete(keyOf(condition));
      this.run.recordConditions?.delete(keyOf(condition));
    }
    const member = setInput === undefined ? undefined : this.catalog.memberDocument(setInput);
    const selectedBy = where.map((condition) => condition.member);
    const excluded: Excluded[] = [];
    const rules = member?.[KEYS.records];
    for (const [taken, requirement] of [...(rules?.[KEYS.requires] ?? []).map((entry) => [true, entry] as const), ...(rules?.[KEYS.excludes] ?? []).map((entry) => [false, entry] as const)]) {
      const keep = records.filter((record) => executionAccepted(record, source[KEYS.records], requirement, taken));
      const kept = new Set(keep);
      const dropped = records.filter((record) => !kept.has(record));
      if (dropped.length) excluded.push({ member: shortMember(source[KEYS.records], requirement[KEYS.member]), values: requirement[KEYS.values], names: dropped.map((record) => recordName(record, source, selectedBy)), taken, reason: rules![KEYS.reason] });
      records = keep;
    }
    return { records, where: stated, undecided, ...(excluded.length ? { excluded } : {}) };
  }

  unmatchedValues(source: IdentitySource, read: ListRead, where: readonly SetCondition[]): void {
    for (const evidence of unmatchedConditions(source, read, where)) {
      const detail = unmatchedConditionExplanation(evidence);
      if (evidence.excluded) throw new RunStop(stops.exclusion_unmatched, detail);
      this.run.notes.push(detail);
    }
  }

  unreadable(records: readonly unknown[], address: string, where: readonly SetCondition[]): void {
    const checked = new Set<string>();
    for (const condition of conditionLeaves(where)) {
      if (condition.compare !== compareModes.date && condition.compare !== compareModes.number || condition.tests?.some((test) => test.operator === "present")) continue;
      for (const path of conditionMembers(condition)) {
        const key = canonicalJson([condition.compare, path]);
        if (checked.has(key)) continue;
        checked.add(key);
        const eligible = condition.coalesce === undefined ? records : records.filter((record) => suppliedMember(record, address, condition) === path);
        const present = eligible.flatMap((record) => memberValues(record, address, path)).filter((value) => value !== undefined && value !== null);
        const bad = present.filter((value) => !readable(condition.compare, value));
        const member = shortMember(address, path);
        const known = this.run.unreadable.findIndex((entry) => entry.member === member && entry.compare === condition.compare);
        const before = known < 0 ? undefined : this.run.unreadable[known];
        const entry = { member, compare: condition.compare, count: bad.length + (before?.count ?? 0), present: present.length + (before?.present ?? 0), example: (before?.example ?? bad[0] ?? null) as JsonValue };
        if (known < 0) this.run.unreadable.push(entry); else this.run.unreadable[known] = entry;
      }
    }
  }

  unreadableStop(collection: string): void {
    const all = this.run.unreadable.find((entry) => entry.count > 0 && entry.count === entry.present);
    if (all !== undefined) throw new RunStop(stops.values_unreadable, unreadableValuesExplanation(all, collection), undefined, undefined, { member: all.member, compare: all.compare, records: all.count, example: all.example });
  }
}
