import { digestGroup, digestIndex, planScopes, recordDigest, sourceRef } from "./identity-index.js";
import type { RunView, RunItemView } from "./state.js";
import { canonicalJson, catalogConfig, digestHex, isObject, type JsonValue } from "@spotultra/server-core";
import type { ProgressLine } from "./persistence-contracts.js";
import { bindings, ownListPrefix, poolFor, pooledSpec, questionRef, roles, sourceKey, type Binding, type Plan, type PlanInput, type PlanStep, type Question } from "../planning/execution-contract.js";
import { runsConfig } from "./config.js";
import type { RunState, GoneParent, OuterRecord, RecordOrigin, RecordToken, StepList } from "./types.js";
import { hasIdentity } from "./match.js";

export { planScopes, sourceRef } from "./identity-index.js";

const { sections } = runsConfig.members;

export type HeldList = Omit<StepList, "asked">;

export function recordOrigin(run: Pick<RunView, "origins">, record: unknown): RecordOrigin | undefined {
  return record !== null && typeof record === "object" ? run.origins.get(record) : undefined;
}

export function runItems<T>(run: { readonly once?: T | undefined; readonly items?: readonly T[] | undefined }): readonly T[] {
  return [...run.once === undefined ? [] : [run.once], ...run.items ?? []];
}

export function targetScope(item: RunItemView): readonly unknown[] | undefined {
  if (item.setRef === undefined && item.outer?.outer === undefined) return undefined;
  const owners = [];
  for (let owner = item.outer; owner; owner = owner.outer) owners.push([owner.ref, owner.identity]);
  return [item.setRef ?? null, owners];
}

export function heldIdentity(run: Pick<RunView, "items" | "plan">, holder: RunItemView | OuterRecord): JsonValue {
  if (hasIdentity(holder.identity)) return holder.identity;
  if ((digestIndex(run)?.groups.get(digestGroup(run, holder))?.size ?? 0) <= 1) return null;
  const digest = recordDigest(holder.record);
  return digest === undefined ? null : { [runsConfig.members.held.record_digest]: digest };
}

export function relocatedItem(run: Pick<RunView, "items" | "plan">, at: RunItemView, line: ProgressLine): RunItemView {
  const digest = line.record_digest;
  if (hasIdentity(at.identity) || digest === undefined || recordDigest(at.record) === digest) return at;
  const scope = canonicalJson(line.scope ?? null);
  const [moved, ...others] = (digestIndex(run)?.byDigest.get(digest) ?? []).filter((candidate) => candidate !== at && candidate.name === line.name && canonicalJson(targetScope(candidate) ?? null) === scope);
  return moved !== undefined && others.length === 0 ? moved : at;
}

export function goneBefore(run: Pick<RunView, "gone" | "goneParents">, parent: GoneParent, list: string): boolean {
  if (hasIdentity(parent.id)) return run.gone.some((entry) => entry.list === list && canonicalJson(entry.id) === canonicalJson(parent.id));
  return isObject(parent.record) && (run.goneParents.get(parent.record)?.has(list) ?? false);
}

export function markGone(run: Pick<RunState, "goneParents">, parent: GoneParent, list: string): void {
  if (isObject(parent.record)) run.goneParents.set(parent.record, (run.goneParents.get(parent.record) ?? new Set<string>()).add(list));
}

export function inputOf(run: Pick<RunView, "plan">, ref: string): PlanInput | undefined {
  return run.plan.inputs.find((input) => input.ref === ref);
}

type LinkKind = Extract<Binding, { readonly ref: string }>["kind"];

export function linkedOrigin(run: Pick<RunView, "plan">, ref: string, links: readonly LinkKind[]): string {
  const seen = new Set<string>();
  let origin = ref;
  for (let binding = inputOf(run, origin)?.binding; !seen.has(origin) && (binding?.kind === bindings.same_as || binding?.kind === bindings.context) && links.includes(binding.kind); binding = inputOf(run, origin)?.binding) {
    seen.add(origin);
    origin = binding.ref;
  }
  return origin;
}

export function copiedMembers(run: Pick<RunView, "plan">, step: PlanStep): readonly string[] {
  const fromStep = (ref: string): boolean => {
    const origin = linkedOrigin(run, ref, [bindings.same_as]);
    const binding = inputOf(run, origin)?.binding;
    return binding?.kind === bindings.set || binding?.kind === bindings.select ? binding.step === step.key : origin === step.serves;
  };
  return run.plan.inputs.flatMap((input) => {
    const binding = input.binding;
    if (binding?.kind === bindings.same_record && fromStep(binding.anchor)) return [binding.record_member];
    if (binding?.kind === bindings.from_record && fromStep(binding.set)) return [binding.member];
    return [];
  });
}

export function ownListStep(run: Pick<RunView, "plan">, key: string): string {
  return run.plan.steps.find((step) => step.role === roles.goal && key.startsWith(ownListPrefix(step.key)))?.key ?? key;
}

export function listKeys(step: PlanStep): readonly string[] {
  const own = (step.own ?? []).map((entry) => entry.key);
  return own.length === 0 ? [step.key] : own;
}

export function heldList(run: Pick<RunView, "plan">, item: RunItemView, key: string): HeldList | undefined {
  const result = item.steps.get(ownListStep(run, key));
  if (result === undefined) return undefined;
  if (result.lists !== undefined) return result.lists[key];
  if (result.records === undefined) return undefined;
  const read = isObject(result.result) && typeof result.result[sections.records_read] === "number" ? { records_read: result.result[sections.records_read] as number } : {};
  return { records: result.records, complete: result.list_complete !== false, returned: true, ...read };
}

export function appliesToItem(step: PlanStep, item: RunItemView): boolean {
  return item.setRef === undefined || step.repeat === item.setRef;
}

export function progressPlace(run: Pick<RunView, "once">, item: RunItemView, step: string): Omit<ProgressLine, "event"> {
  const scope = targetScope(item);
  const digest = hasIdentity(item.identity) ? undefined : recordDigest(item.record);
  const complex = item.batch !== undefined || item.batches !== undefined || item.outer !== undefined;
  return {
    item: item.index, name: item.name, step, ...(scope ? { scope } : {}), ...(item === run.once ? { once: true } : {}),
    ...(item.identity === undefined ? {} : { identity: item.identity }),
    ...(digest === undefined ? {} : { record_digest: digest }),
    ...(complex ? { target_digest: digestHex(canonicalJson([item.batch?.identities ?? null, item.outer?.identity ?? null, ...item.batches === undefined ? [] : [[...item.batches].map(([ref, selection]) => [ref, selection.identities])]])) } : {}),
  };
}

export function repetition(plan: Plan): string {
  return canonicalJson([plan.set?.ref ?? null, (plan.sets ?? []).map(({ ref }) => ref), plan.steps.filter(({ role }) => role === roles.goal).map(({ key, repeat }) => [key, repeat ?? null])]);
}

export function runsOnce(run: Pick<RunView, "plan">, key: string): boolean {
  return run.plan.set?.once?.includes(key) === true;
}

export function planStep(run: Pick<RunView, "plan">, key: string): PlanStep | undefined {
  return run.plan.steps.find((step) => step.key === key);
}

export function lookupStepFor(run: Pick<RunView, "plan">, ref: string): PlanStep | undefined {
  return run.plan.steps.find((candidate) => candidate.role === roles.lookup && questionRef(candidate) === ref && !readElsewhere(run, candidate));
}

export function readElsewhere(run: Pick<RunView, "plan">, step: PlanStep): boolean {
  return step.role === roles.search || pooledSpec(inputOf(run, step.serves ?? step.key)?.binding, step.key) !== undefined;
}

export function poolMembers(run: Pick<RunView, "plan">, step: PlanStep): PlanStep[] {
  return poolFor(inputOf(run, step.serves ?? step.key)?.binding, step.key).flatMap((key) => planStep(run, key) ?? []);
}

export function stepSourceKey(step: PlanStep): string | undefined {
  return step.source === undefined ? undefined : sourceKey(step.source);
}

export function listedIn(pool: readonly PlanStep[], held: Partial<Pick<RecordToken, "operation" | "list">>): PlanStep | undefined {
  return pool.find((entry) => held.list === undefined ? entry.operation === held.operation : stepSourceKey(entry) === held.list);
}

export function recordDependent(run: Pick<RunView, "plan">, key: string, seen: ReadonlySet<string> = new Set()): boolean {
  if (seen.has(key)) return false;
  const reached = new Set([...seen, key]);
  return run.plan.inputs.some((input) => input.step === key && (input.binding?.kind === bindings.record_member || input.binding?.kind === bindings.context && planStep(run, input.binding.ref) !== undefined && recordDependent(run, input.binding.ref, reached)));
}

export function resultItem(run: Pick<RunView, "items" | "once" | "plan">, item: RunItemView | undefined, key: string): RunItemView | undefined {
  if (runsOnce(run, key)) return run.once;
  const step = planStep(run, key);
  if (item === run.once && step?.repeat !== undefined) return undefined;
  if (item === undefined || step?.repeat === undefined || appliesToItem(step, item)) return item;
  const ref = sourceRef(run, step.repeat);
  let owner: RunItemView | OuterRecord | undefined;
  if (sourceRef(run, item.setRef ?? "") === ref) owner = item;
  else for (let parent = item.outer; parent; parent = parent.outer) if (sourceRef(run, parent.ref) === ref) { owner = parent; break; }
  if (owner === undefined) return undefined;
  const lineage = new Map<string, string>();
  for (let parent = owner.outer; parent; parent = parent.outer) lineage.set(sourceRef(run, parent.ref), canonicalJson(heldIdentity(run, parent)));
  const matches = (run.items ?? []).filter((candidate) => {
    if (candidate.setRef !== step.repeat) return false;
    for (let parent = candidate.outer; parent; parent = parent.outer) if (lineage.get(sourceRef(run, parent.ref)) !== canonicalJson(heldIdentity(run, parent))) return false;
    const identities = candidate.batch?.identities ?? candidate.batches?.get(step.repeat!)?.identities;
    if (identities !== undefined) {
      if ("batch" in owner && owner.batch !== undefined) return canonicalJson(identities) === canonicalJson(owner.batch.identities);
      return identities.some((identity) => canonicalJson(identity) === canonicalJson(owner.identity ?? null));
    }
    return canonicalJson(heldIdentity(run, candidate)) === canonicalJson(heldIdentity(run, owner));
  });
  return matches.length === 1 ? matches[0] : undefined;
}

export function selectionRefs(run: Pick<RunView, "plan">): string[] {
  return [...new Set(planScopes(run).flatMap((set) => set.collections ?? [set.ref]))];
}

export function choiceScope(run: Pick<RunView, "items" | "plan">, item: RunItemView, step: PlanStep | undefined): string {
  if (step?.repeat !== undefined) for (let owner = item.outer; owner; owner = owner.outer) {
    if (sourceRef(run, owner.ref) !== sourceRef(run, step.repeat)) continue;
    const lineage = [];
    for (let parent = owner.outer; parent; parent = parent.outer) lineage.push([sourceRef(run, parent.ref), heldIdentity(run, parent)]);
    return canonicalJson([sourceRef(run, step.repeat), heldIdentity(run, owner), lineage]);
  }
  return canonicalJson([heldIdentity(run, item), item.name, targetScope(item) ?? null, item.batch?.identities ?? null, ...item.batches === undefined ? [] : [[...item.batches].map(([ref, selection]) => [ref, selection.identities])]]);
}

export function choiceItem(run: Pick<RunView, "items" | "plan">, question: Question | undefined): RunItemView | undefined {
  const facts = question?.facts;
  if (typeof facts?.request_item !== "number") return run.items?.[0];
  const item = run.items?.find((candidate) => candidate.index === facts.request_item);
  const step = run.plan.steps.find((candidate) => questionRef(candidate) === question?.ref);
  return item !== undefined && choiceScope(run, item, step) === facts.selection_scope ? item : undefined;
}

export function readOnly(run: Pick<RunView, "plan">): boolean {
  return !run.plan.steps.some((step) => step.role === roles.goal && step.effect === catalogConfig.effects.write);
}

export function unreachedRead(run: Pick<RunView, "plan" | "recordRun" | "fileRun">, item: RunItemView): boolean {
  return run.recordRun === undefined && run.fileRun === undefined && readOnly(run) && [...item.steps.values()].every((result) => result.outcome === runsConfig.codes.outcomes.not_sent);
}

export function readsSet(run: Pick<RunView, "plan">): boolean {
  return run.plan.set !== undefined && readOnly(run);
}

export function repeatedSteps(run: RunView): PlanStep[] {
  const items = run.items ?? [];
  if (items.length <= runsConfig.limits.singular && !run.plan.sets && !readsSet(run)) return [];
  return run.plan.steps.filter((step) => step.role === roles.goal && step.effect === catalogConfig.effects.read && !runsOnce(run, step.key) && items.some((item) => { const held = item.steps.get(step.key); return held?.records !== undefined || held?.lists !== undefined; }));
}
