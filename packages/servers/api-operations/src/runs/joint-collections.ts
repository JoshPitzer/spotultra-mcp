import { canonicalJson, interleave } from "@spotultra/server-core";
import { runsConfig } from "./config.js";
import { RunStop } from "./run-errors.js";
import type { OuterRecord, RunItem, Selection } from "./types.js";

function ownerKey(owner: OuterRecord | undefined): string {
  const lineage = [];
  for (let at = owner; at; at = at.outer) lineage.push([at.ref, at.identity]);
  return canonicalJson(lineage);
}

export function jointCollectionItems(refs: readonly string[], selections: ReadonlyMap<string, Selection>, maximum: (ref: string, item: RunItem) => number | undefined): RunItem[] {
  const owners = new Map<string, OuterRecord | undefined>();
  const indices = new Map<string, Map<string, number[]>>();
  for (const ref of refs) {
    const selection = selections.get(ref);
    if (!selection) throw new RunStop(runsConfig.codes.stop_reasons.stalled, runsConfig.texts.not_sent);
    const groups = new Map<string, number[]>();
    for (const index of selection.identities.keys()) {
      const owner = selection.owners?.[index];
      const key = ownerKey(owner);
      owners.set(key, owner);
      const members = groups.get(key) ?? [];
      members.push(index);
      groups.set(key, members);
    }
    indices.set(ref, groups);
  }
  const items: RunItem[] = [];
  for (const [key, outer] of owners) {
    const batches = new Map<string, Selection>();
    for (const ref of refs) {
      const selection = selections.get(ref)!;
      const group = indices.get(ref)!.get(key) ?? [];
      batches.set(ref, {
        ...selection, indices: group.map((index) => selection.indices?.[index] ?? index), records: group.map((index) => selection.records[index]),
        identities: group.map((index) => selection.identities[index]!), names: group.map((index) => selection.names[index]!),
        ...(outer ? { owners: group.map(() => outer) } : {}),
      });
    }
    const item = { index: items.length, name: outer?.name ?? refs.join(runsConfig.texts.list_separator), setRef: refs[0]!, batches, steps: new Map(), ...(outer ? { outer } : {}) };
    for (const [ref, collection] of batches) {
      const limit = maximum(ref, item);
      if (limit !== undefined && collection.records.length > limit) {
        throw new RunStop(runsConfig.codes.stop_reasons.element_limit,
          interleave(runsConfig.texts.joint_collection_limit, [ref, String(Math.max(0, limit)), String(collection.records.length)]));
      }
    }
    items.push(item);
  }
  return items;
}
