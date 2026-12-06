import { canonicalJson, digestHex, isObject, type JsonValue } from "@spotultra/server-core";
import type { ProgressLine } from "./disk.js";
import { bindings, type PlanInput, type PlanStep, type Question } from "../planning/index.js";
import { runsConfig } from "./config.js";
import type { OuterRecord, RecordOrigin, RunItem, RunState } from "./types.js";

export function recordOrigin(run: RunState, record: unknown): RecordOrigin | undefined {
  return record !== null && typeof record === "object" ? run.origins.get(record) : undefined;
}

export function targetScope(item: RunItem): readonly unknown[] | undefined {
  if (item.setRef === undefined && item.outer?.outer === undefined) return undefined;
  const owners = [];
  for (let owner = item.outer; owner; owner = owner.outer) owners.push([owner.ref, owner.identity]);
  return [item.setRef ?? null, owners];
}

export function hasIdentity(identity: JsonValue | undefined): identity is Exclude<JsonValue, null> {
  return identity !== undefined && identity !== null;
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

function namedDigests(run: RunState): ReadonlyMap<string, ReadonlySet<string>> {
  const items = run.items;
  if (items === undefined) return new Map();
  if (run.namedDigests?.items === items && run.namedDigests.count === items.length) return run.namedDigests.digests;
  const digests = new Map<string, Set<string>>();
  const note = (holder: Holder): void => {
    if (hasIdentity(holder.identity)) return;
    const digest = recordDigest(holder.record);
    if (digest === undefined) return;
    const group = digestGroup(run, holder);
    digests.set(group, (digests.get(group) ?? new Set<string>()).add(digest));
  };
  for (const item of items) {
    note(item);
    for (let owner = item.outer; owner; owner = owner.outer) note(owner);
  }
  run.namedDigests = { items, count: items.length, digests };
  return digests;
}

export function heldIdentity(run: RunState, holder: Holder): JsonValue {
  if (hasIdentity(holder.identity)) return holder.identity;
  if ((namedDigests(run).get(digestGroup(run, holder))?.size ?? 0) <= 1) return null;
  const digest = recordDigest(holder.record);
  return digest === undefined ? null : { [runsConfig.members.held.record_digest]: digest };
}

function unidentifiedItems(run: RunState): ReadonlyMap<string, readonly RunItem[]> {
  const items = run.items;
  if (items === undefined) return new Map();
  if (run.unidentified?.items === items && run.unidentified.count === items.length) return run.unidentified.index;
  const index = new Map<string, RunItem[]>();
  for (const item of items) {
    if (hasIdentity(item.identity)) continue;
    const digest = recordDigest(item.record);
    if (digest === undefined) continue;
    const held = index.get(digest);
    if (held === undefined) index.set(digest, [item]);
    else held.push(item);
  }
  run.unidentified = { items, count: items.length, index };
  return index;
}

export function relocatedItem(run: RunState, at: RunItem, line: ProgressLine): RunItem {
  const digest = line.record_digest;
  if (hasIdentity(at.identity) || digest === undefined || recordDigest(at.record) === digest) return at;
  const scope = canonicalJson(line.scope ?? null);
  const [moved, ...others] = (unidentifiedItems(run).get(digest) ?? []).filter((candidate) => candidate !== at && candidate.name === line.name && canonicalJson(targetScope(candidate) ?? null) === scope);
  return moved !== undefined && others.length === 0 ? moved : at;
}

export function sameAsOrigin(run: RunState, ref: string): string {
  let origin = ref;
  for (let binding = inputOf(run, origin)?.binding; binding?.kind === bindings.same_as && binding.ref !== origin; binding = inputOf(run, origin)?.binding) origin = binding.ref;
  return origin;
}

function inputOf(run: RunState, ref: string): PlanInput | undefined {
  return run.plan.inputs.find((input) => input.ref === ref);
}

export function copiedMembers(run: RunState, step: PlanStep): readonly string[] {
  const fromStep = (ref: string): boolean => {
    const origin = sameAsOrigin(run, ref);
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
