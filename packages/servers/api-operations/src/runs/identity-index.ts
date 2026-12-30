import { canonicalJson, digestHex, isObject } from "@spotultra/server-core";
import type { PlanSet } from "../planning/execution-contract.js";
import type { DigestIndex, OuterRecord, RunItemView, RunView } from "./types.js";
import { hasIdentity } from "./match.js";

type IdentityView = Pick<RunView, "items" | "plan">;
type IdentityCache = { index?: DigestIndex };
const caches = new WeakMap<object, IdentityCache>();

function cacheFor(run: object): IdentityCache {
  let cache = caches.get(run);
  if (cache === undefined) {
    cache = {};
    caches.set(run, cache);
  }
  return cache;
}

export function shareIdentityIndex(run: object, view: object): void {
  caches.set(view, cacheFor(run));
}

export function recordDigest(record: unknown): string | undefined {
  return isObject(record) ? digestHex(canonicalJson(record)) : undefined;
}

type Holder = RunItemView | OuterRecord;

function holderRef(holder: Holder): string | null {
  return ("ref" in holder ? holder.ref : holder.setRef) ?? null;
}

export function digestGroup(run: IdentityView, holder: Holder): string {
  const ref = holderRef(holder);
  return canonicalJson([ref === null ? null : sourceRef(run, ref), holder.name]);
}

export function digestIndex(run: IdentityView): DigestIndex | undefined {
  const items = run.items;
  if (items === undefined) return undefined;
  const cache = cacheFor(run);
  const cached = cache.index;
  if (cached?.items === items && cached.count === items.length) return cached;
  const byDigest = new Map<string, RunItemView[]>();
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
  const index = { items, count: items.length, byDigest, groups };
  cache.index = index;
  return index;
}

export function planScopes(run: Pick<RunView, "plan">): readonly PlanSet[] {
  return run.plan.sets ?? (run.plan.set ? [run.plan.set] : []);
}

export function sourceRef(run: IdentityView, ref: string): string {
  const seen = new Set<string>();
  for (;;) {
    const scopes = planScopes(run);
    const source = scopes.find((set) => set.ref === ref)?.source_ref ?? scopes.find((set) => set.sources?.[ref] !== undefined)?.sources?.[ref];
    if (source === undefined || seen.has(ref)) return ref;
    seen.add(ref);
    ref = source;
  }
}
