import { KEYS, compareModes, interleave, isArrayMember, shortMember, type JsonObject } from "@spotultra/server-core";
import { bindings, excludesValues, fragmentAlso, fragmentSays, ownListRef, testReadings, type Plan, type PlanStep, type SetCondition, type TestReading } from "../planning/execution-contract.js";
import { runsConfig } from "./config.js";
import type { Selection } from "./types.js";

const { members, texts } = runsConfig;

export interface SentenceContext {
  readonly steps: readonly PlanStep[];
  readonly selections?: ReadonlyMap<string, Selection>;
}

function conditionRecord(context: SentenceContext, condition: SetCondition): string {
  const selection = condition.resource_step === undefined ? undefined : context.selections?.get(condition.resource_step);
  const name = selection?.names[0];
  const id = selection?.identities[0];
  if (name === undefined && (id === undefined || id === null)) return JSON.stringify(condition.match ?? condition.value ?? null);
  if (id === undefined || id === null || String(id) === name) return name ?? String(id);
  return interleave(texts.named_with_id, [name === undefined || name.length === 0 ? texts.unnamed : name, String(id)]);
}

function subject(member: string): string {
  return isArrayMember(member) ? interleave(texts.condition_says.array_subject, [member]) : member;
}

function boundSays(condition: SetCondition, member: string): string {
  const says = texts.condition_says;
  const date = condition.compare === compareModes.date;
  const clauses = testReadings(condition).map((reading) => {
    if (reading.kind === "present") return interleave(says.present, [member]);
    if (reading.kind === "equal" || reading.kind === "less_equal" || reading.kind === "greater_equal" || reading.kind === "field") return interleave(says[reading.kind], [subject(member), JSON.stringify(reading.operand)]);
    if (reading.kind === "absent") return isArrayMember(member) ? interleave(says.absent_array, [member]) : interleave(condition.compare === compareModes.date || condition.compare === compareModes.number ? says.absent : says.absent_empty, [member]);
    const stated = JSON.stringify(reading.operand);
    if (!date) return interleave(reading.kind === "less" ? says.number_below : says.number_above, [subject(member), stated]);
    const parts = reading.kind === "less" ? reading.whole_day ? says.date_before_day : says.date_before : reading.whole_day ? says.date_after_day : says.date_after;
    return interleave(parts, [subject(member), reading.at ?? stated, stated]);
  });
  const absentOnly = testReadings(condition).some((reading) => reading.kind === "absent");
  return clauses.join(says.clause_separator) + (condition.comparison === undefined ? "" : interleave(says.units, [condition.comparison.unit])) + (absentOnly ? "" : condition.or_absent === true ? says.or_absent : says.unreadable_not_selected);
}

function countSays(child: NonNullable<SetCondition["child"]>, named: string, predicate: string): string {
  const says = texts.condition_says.aggregate;
  const comparisons: Readonly<Partial<Record<TestReading["kind"], readonly string[]>>> = says.comparisons;
  const threshold = testReadings(child.count!).flatMap((reading) => {
    const parts = comparisons[reading.kind];
    return parts === undefined ? [] : [interleave(parts, [JSON.stringify(reading.operand)])];
  }).join(says.join);
  const subject = child.distinct_by === undefined ? says.records : interleave(says.distinct, [shortMember(child.records, child.distinct_by)]);
  return interleave(says.description, [named, subject, threshold, predicate || says.all_children]);
}

export function conditionSays(context: SentenceContext, records: string, condition: SetCondition): string {
  const says = texts.condition_says;
  if (condition.branches !== undefined) return interleave(says.group, [condition.branches.map((branch) => branch.map((entry) => conditionSays(context, records, entry)).join(says.all_join)).join(says.any_join)]);
  if (condition.group !== undefined) return interleave(says.group, [condition.group.of.map((entry) => conditionSays(context, records, entry)).join(condition.group.operator === "all_of" ? says.all_join : says.any_join)]);
  if (condition.coalesce !== undefined) {
    const { coalesce, ...test } = condition;
    return interleave(says.coalesce, [coalesce.map((field) => shortMember(records, field)).join(texts.list_separator), conditionSays(context, records, test)]);
  }
  const alternatives = condition.alternatives;
  const member = shortMember(records, condition.member);
  const array = isArrayMember(member);
  if (condition.compare === compareModes.child_list && condition.child !== undefined) {
    const child = condition.child;
    const step = context.steps.find((candidate) => candidate.key === child.step);
    const inner = child.where.map((entry) => conditionSays(context, child.records, entry)).join(says.clause_separator);
    const named = step === undefined ? child.operation : interleave(says.list_named, [step.name, step.operation]);
    if (child.count !== undefined) return countSays(child, named, inner);
    if (child.latest !== undefined) return interleave(says.latest_where, [named, shortMember(child.records, child.latest.member), child.latest.basis, inner]);
    if (child.none === true) return child.where.length === 0 ? interleave(says.child_empty, [named]) : interleave(says.child_none, [named, inner]);
    return interleave(says.child_list, [named, inner]);
  }
  const fragment = fragmentSays(condition);
  const also = fragmentAlso(condition);
  if (fragment !== undefined && also !== undefined) return interleave(array ? texts.condition_fragment_array : texts.condition_fragment, [member, fragment, also]);
  if (alternatives !== undefined) {
    const parts = excludesValues(alternatives.operator) ? array ? texts.condition_none_of_array : texts.condition_none_of : array ? texts.condition_any_of_array : texts.condition_any_of;
    const values = alternatives.of.map((alternative) => alternative.resource_step === undefined ? fragmentSays(alternative) ?? JSON.stringify(alternative.value ?? null) : conditionRecord(context, alternative));
    return interleave(parts, [member, values.join(texts.list_separator)]);
  }
  if (condition.tests !== undefined) return boundSays(condition, member);
  if (condition.resource_step !== undefined) return interleave(says.identity, [subject(member), conditionRecord(context, condition)]);
  const parts = condition.compare === compareModes.value ? says.value : condition.compare === compareModes.fixed_values ? says.fixed : says.identity;
  return interleave(parts, [subject(member), JSON.stringify(condition.value ?? null) + (condition.mapped_from === undefined ? "" : interleave(says.mapped_from, [JSON.stringify(condition.mapped_from)]))]);
}

function readAs(context: SentenceContext, records: string | undefined, where: readonly SetCondition[]): readonly string[] {
  return records === undefined ? [] : where.map((condition) => conditionSays(context, records, condition));
}

export type ReadAs = readonly (readonly [string, readonly string[]])[];

export function conditionsView(entries: ReadAs): JsonObject {
  const refs = Object.fromEntries(entries.filter(([, sentences]) => sentences.length > 0).map(([ref, sentences]) => [ref, [...sentences]]));
  return Object.keys(refs).length ? { [members.sections.conditions_read_as]: refs } : {};
}

export interface SetConditions {
  readonly ref: string;
  readonly records: string;
  readonly where: readonly SetCondition[];
}

export function setConditions(plan: Pick<Plan, "inputs" | "steps">): readonly SetConditions[] {
  return plan.inputs.flatMap((input) => {
    const records = plan.steps.find((step) => step.key === input.ref)?.source?.[KEYS.records];
    return input.binding?.kind === bindings.set && records !== undefined ? [{ ref: input.ref, records, where: input.binding.where }] : [];
  });
}

export function plannedConditions(plan: Plan): JsonObject {
  const context: SentenceContext = { steps: plan.steps };
  const own = plan.steps.map((step) => [ownListRef(step.key), readAs(context, step.own?.source[KEYS.records], step.own?.where ?? [])] as const);
  const sets = setConditions(plan).map((set) => [set.ref, readAs(context, set.records, set.where)] as const);
  return conditionsView([...own, ...sets]);
}
