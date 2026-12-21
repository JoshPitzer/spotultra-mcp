import { KEYS, collectionPath, interleave, sourcesConfig, type ListEntry } from "@spotultra/server-core";
import { planningConfig } from "./config.js";
import { ownListRef } from "./references.js";
import type { OwnPlace } from "./types.js";

const { refs, texts } = planningConfig;

export function ownListPrefix(step: string): string {
  return ownListRef(step) + refs.own_list_separator;
}

export function placeLabel(place: OwnPlace, collection: string): string {
  return place.name === undefined ? collection : interleave(texts.named_list, [place.name, collection]);
}

export function ownPlaces(step: string, lists: readonly ListEntry[]): readonly OwnPlace[] {
  if (lists.length === 1) return [{ ref: ownListRef(step), key: step, list: lists[0]! }];
  return lists.map((list) => {
    const name = (collectionPath(list[KEYS.records]) ?? []).join(sourcesConfig.addresses.member_separator);
    const named = ownListPrefix(step) + name;
    return { ref: named, key: named, name, list };
  });
}
