import { KEYS, shortMember } from "@spotultra/server-core";
import { planningConfig } from "./config.js";
import type { PlannedSet } from "./build-types.js";

export function selectionRecordMembers(set: PlannedSet): string[] {
    if (set.source === undefined) return [...planningConfig.content.file_set.members];
    const name = set.source[KEYS.name];
    return [...new Set([...set.source[KEYS.match_on], ...(name === null ? [] : [name]), ...(set.list?.[KEYS.show] ?? [])])];
  }

export function selectionShortMember(set: PlannedSet, member: string): string {
    return set.source === undefined ? member : shortMember(set.source[KEYS.records], member);
  }

export function levelsOf(member: string, marker: string): number {
    return member.split(marker).length - 1;
  }
