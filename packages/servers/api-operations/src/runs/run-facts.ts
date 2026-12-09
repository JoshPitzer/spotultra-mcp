import { canonicalJson, catalogConfig, digestHex, isObject, type JsonValue } from "@spotultra/server-core";
import type { ProgressLine } from "./disk.js";
import { bindings, roles, type Binding, type PlanInput, type PlanStep, type Question } from "../planning/index.js";
import { runsConfig } from "./config.js";
import type { DigestIndex, GoneParent, OuterRecord, RecordOrigin, RunItem, RunState } from "./types.js";
import { hasIdentity } from "./match.js";

export function recordOrigin(run: RunState, record: unknown): RecordOrigin | undefined {
  return record !== null && typeof record === "object" ? run.origins.get(record) : undefined;
}

export function targetScope(item: RunItem): readonly unknown[] | undefined {
  if (item.setRef === undefined && item.outer?.outer === undefined) return undefined;
  const owners = [];
  for (let owner = item.outer; owner; owner = owner.outer) owners.push([owner.ref, owner.identity]);
  return [item.setRef ?? null, owners];
}

function recordDigest(record: unknown): string | undefined {
  return isObject(record) ? digestHex(canonicalJson(record)) : undefined;
}

type Holder = RunItem | OuterRecord;

function holderRef(holder: Holder): string | null {
  return ("ref" in holder ? holder.ref : holder.setRef) ?? null;
}

function digestGroup(run: RunState, holder: Holder): string {
  const ref = holderRef(holder);
  return canonicalJson([ref === null ? null : sourceRef(run, ref), holder.name]);
}

function digestIndex(run: RunState): DigestIndex | undefined {
  const items = run.items;
  if (items === undefined) return undefined;
  if (run.digestIndex?.items === items && run.digestIndex.count === items.length) return run.digestIndex;
  const byDigest = new Map<string, RunItem[]>();
  const groups = new Map<string, Set<string>>();
  const note = (holder: Holder): string | undefined => {
    if (hasIdentity(holder.identity)) return undefined;
    const digest = recordDigest(holder.record);
    if (digest === undefined) return undefined;
    const group = digestGroup(run, holder);
    groups.set(group, (groups.get(group) ?? new Set<string>()).add(digest));
    return digest;
  };
  for (const item of items) {
    for (let owner = item.outer; owner; owner = owner.outer) note(owner);
    const digest = note(item);
    if (digest === undefined) continue;
    const held = byDigest.get(digest);
    if (held === undefined) byDigest.set(digest, [item]);
    else held.push(item);
  }
  run.digestIndex = { items, count: items.length, byDigest, groups };
  return run.digestIndex;
}

export function heldIdentity(run: RunState, holder: Holder): JsonValue {
  if (hasIdentity(holder.identity)) return holder.identity;
  if ((digestIndex(run)?.groups.get(digestGroup(run, holder))?.size ?? 0) <= 1) return null;
  const digest = recordDigest(holder.record);
  return digest === undefined ? null : { [runsConfig.members.held.record_digest]: digest };
}

export function relocatedItem(run: RunState, at: RunItem, line: ProgressLine): RunItem {
  const digest = line.record_digest;
  if (hasIdentity(at.identity) || digest === undefined || recordDigest(at.record) === digest) return at;
  const scope = canonicalJson(line.scope ?? null);
  const [moved, ...others] = (digestIndex(run)?.byDigest.get(digest) ?? []).filter((candidate) => candidate !== at && candidate.name === line.name && canonicalJson(targetScope(candidate) ?? null) === scope);
  return moved !== undefined && others.length === 0 ? moved : at;
}

export function goneBefore(run: RunState, parent: GoneParent, list: string): boolean {
  if (hasIdentity(parent.id)) return run.gone.some((entry) => entry.list === list && canonicalJson(entry.id) === canonicalJson(parent.id));
  return isObject(parent.record) && (run.goneParents.get(parent.record)?.has(list) ?? false);
}

export function markGone(run: RunState, parent: GoneParent, list: string): void {
  if (isObject(parent.record)) run.goneParents.set(parent.record, (run.goneParents.get(parent.record) ?? new Set<string>()).add(list));
}

export function inputOf(run: RunState, ref: string): PlanInput | undefined {
  return run.plan.inputs.find((input) => input.ref === ref);
}

type LinkKind = Extract<Binding, { readonly ref: string }>["kind"];

export function linkedOrigin(run: RunState, ref: string, links: readonly LinkKind[]): string {
  const seen = new Set<string>();
  let origin = ref;
  for (let binding = inputOf(run, origin)?.binding; !seen.has(origin) && (binding?.kind === bindings.same_as || binding?.kind === bindings.context) && links.includes(binding.kind); binding = inputOf(run, origin)?.binding) {
    seen.add(origin);
    origin = binding.ref;
  }
  return origin;
}

export function copiedMembers(run: RunState, step: PlanStep): readonly string[] {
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

export function appliesToItem(step: PlanStep, item: RunItem): boolean {
  return item.setRef === undefined || step.repeat === item.setRef;
}

export function progressPlace(run: RunState, item: RunItem, step: string): Omit<ProgressLine, "event"> {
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

export function runsOnce(run: RunState, key: string): boolean {
  return run.plan.set?.once?.includes(key) === true;
}

export function planStep(run: RunState, key: string): PlanStep | undefined {
  return run.plan.steps.find((step) => step.key === key);
}

export function sourceRef(run: RunState, ref: string): string {
  const seen = new Set<string>();
  for (;;) {
    const scopes = run.plan.sets ?? (run.plan.set ? [run.plan.set] : []);
    const source = scopes.find((set) => set.ref === ref)?.source_ref ?? scopes.find((set) => set.sources?.[ref] !== undefined)?.sources?.[ref];
    if (source === undefined || seen.has(ref)) return ref;
    seen.add(ref);
    ref = source;
  }
}

export function resultItem(run: RunState, item: RunItem | undefined, key: string): RunItem | undefined {
  if (runsOnce(run, key)) return run.once;
  const step = planStep(run, key);
  if (item === run.once && step?.repeat !== undefined) return undefined;
  if (item === undefined || step?.repeat === undefined || appliesToItem(step, item)) return item;
  const ref = sourceRef(run, step.repeat);
  let owner: RunItem | OuterRecord | undefined;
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

export function selectionRefs(run: RunState): string[] {
  return [...new Set((run.plan.sets ?? (run.plan.set ? [run.plan.set] : [])).flatMap((set) => set.collections ?? [set.ref]))];
}

export function choiceScope(run: RunState, item: RunItem, step: PlanStep | undefined): string {
  if (step?.repeat !== undefined) for (let owner = item.outer; owner; owner = owner.outer) {
    if (sourceRef(run, owner.ref) !== sourceRef(run, step.repeat)) continue;
    const lineage = [];
    for (let parent = owner.outer; parent; parent = parent.outer) lineage.push([sourceRef(run, parent.ref), heldIdentity(run, parent)]);
    return canonicalJson([sourceRef(run, step.repeat), heldIdentity(run, owner), lineage]);
  }
  return canonicalJson([heldIdentity(run, item), item.name, targetScope(item) ?? null, item.batch?.identities ?? null, ...item.batches === undefined ? [] : [[...item.batches].map(([ref, selection]) => [ref, selection.identities])]]);
}

export function choiceItem(run: RunState, question: Question | undefined): RunItem | undefined {
  const facts = question?.facts;
  if (typeof facts?.request_item !== "number") return run.items?.[0];
  const item = run.items?.find((candidate) => candidate.index === facts.request_item);
  const step = run.plan.steps.find((candidate) => candidate.serves === question?.ref);
  return item !== undefined && choiceScope(run, item, step) === facts.selection_scope ? item : undefined;
}

export function readOnly(run: RunState): boolean {
  return !run.plan.steps.some((step) => step.role === roles.goal && step.effect === catalogConfig.effects.write);
}

export function repeatedSteps(run: RunState): PlanStep[] {
  const items = run.items ?? [];
  if (items.length <= runsConfig.limits.singular && !run.plan.sets) return [];
  return run.plan.steps.filter((step) => step.role === roles.goal && step.effect === catalogConfig.effects.read && !runsOnce(run, step.key) && items.some((item) => item.steps.get(step.key)?.records !== undefined));
}
