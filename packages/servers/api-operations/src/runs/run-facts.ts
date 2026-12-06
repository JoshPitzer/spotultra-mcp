import { canonicalJson, digestHex, type JsonValue } from "@spotultra/server-core";
import type { ProgressLine } from "./disk.js";
import type { PlanStep, Question } from "../planning/index.js";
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

export function recordDigest(record: unknown): string | undefined {
  return record !== null && typeof record === "object" ? digestHex(canonicalJson(record as JsonValue)) : undefined;
}

const twinsByRun = new WeakMap<object, { readonly count: number; readonly digests: Map<string, Set<string>> }>();

function namedDigests(run: RunState): Map<string, Set<string>> {
  const items = run.items ?? [];
  const cached = twinsByRun.get(items);
  if (cached !== undefined && cached.count === items.length) return cached.digests;
  const digests = new Map<string, Set<string>>();
  const note = (name: string, identity: JsonValue | undefined, record: unknown): void => {
    if ((identity ?? null) !== null) return;
    const digest = recordDigest(record);
    if (digest !== undefined) digests.set(name, (digests.get(name) ?? new Set<string>()).add(digest));
  };
  for (const item of items) {
    note(item.name, item.identity, item.record);
    for (let owner = item.outer; owner; owner = owner.outer) note(owner.name, owner.identity, owner.record);
  }
  twinsByRun.set(items, { count: items.length, digests });
  return digests;
}

// A record of a list with no key has no ID. Only where another record with no ID has the same name does the record itself tell them apart.
export function heldIdentity(run: RunState, identity: JsonValue | undefined, record: unknown, name: string): JsonValue {
  if (identity !== undefined && identity !== null) return identity;
  if ((namedDigests(run).get(name)?.size ?? 0) < 2) return null;
  const digest = recordDigest(record);
  return digest === undefined ? null : { record: digest };
}

export function appliesToItem(step: PlanStep, item: RunItem): boolean {
  return item.setRef === undefined || step.repeat === item.setRef;
}

export function progressPlace(run: RunState, item: RunItem, step: string): Omit<ProgressLine, "event"> {
  const scope = targetScope(item);
  const digest = (item.identity ?? null) === null ? recordDigest(item.record) : undefined;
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
  for (let parent = owner.outer; parent; parent = parent.outer) lineage.set(sourceRef(run, parent.ref), canonicalJson(heldIdentity(run, parent.identity, parent.record, parent.name)));
  const matches = (run.items ?? []).filter((candidate) => {
    if (candidate.setRef !== step.repeat) return false;
    for (let parent = candidate.outer; parent; parent = parent.outer) if (lineage.get(sourceRef(run, parent.ref)) !== canonicalJson(heldIdentity(run, parent.identity, parent.record, parent.name))) return false;
    const identities = candidate.batch?.identities ?? candidate.batches?.get(step.repeat!)?.identities;
    if (identities !== undefined) {
      if ("batch" in owner && owner.batch !== undefined) return canonicalJson(identities) === canonicalJson(owner.batch.identities);
      return identities.some((identity) => canonicalJson(identity) === canonicalJson(owner.identity ?? null));
    }
    return canonicalJson(heldIdentity(run, candidate.identity, candidate.record, candidate.name)) === canonicalJson(heldIdentity(run, owner.identity, owner.record, owner.name));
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
    for (let parent = owner.outer; parent; parent = parent.outer) lineage.push([sourceRef(run, parent.ref), heldIdentity(run, parent.identity, parent.record, parent.name)]);
    return canonicalJson([sourceRef(run, step.repeat), heldIdentity(run, owner.identity, owner.record, owner.name), lineage]);
  }
  return canonicalJson([heldIdentity(run, item.identity, item.record, item.name), item.name, targetScope(item) ?? null, item.batch?.identities ?? null, ...item.batches === undefined ? [] : [[...item.batches].map(([ref, selection]) => [ref, selection.identities])]]);
}

export function choiceItem(run: RunState, question: Question | undefined): RunItem | undefined {
  const facts = question?.facts;
  if (typeof facts?.request_item !== "number") return run.items?.[0];
  const item = run.items?.find((candidate) => candidate.index === facts.request_item);
  const step = run.plan.steps.find((candidate) => candidate.serves === question?.ref);
  return item !== undefined && choiceScope(run, item, step) === facts.selection_scope ? item : undefined;
}
