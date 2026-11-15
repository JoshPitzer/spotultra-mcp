import type { JsonValue } from "../shared/json.js";
import { readPath, requestAddress, slotKeyOf, slotKeysWithin } from "../sources/index.js";
import { sourcesConfig } from "../sources/config.js";

const { addresses } = sourcesConfig;

export interface MemberValue {
  readonly member: string;
  readonly value: unknown;
}

interface Spread {
  readonly member: string;
  readonly container: Record<string, unknown> | unknown[];
  readonly key: string | number;
  readonly rest: string;
  readonly value: unknown;
}

function write(container: Record<string, unknown> | unknown[], key: string | number, rest: string, value: unknown, member: string, spread: Spread[] | undefined, unplaced: string[]): void {
  const target = container as Record<string | number, unknown>;
  if (rest.length === 0) { target[key] = value; return; }
  if (rest.startsWith(addresses.array_marker)) {
    const tail = rest.slice(addresses.array_marker.length);
    if (!Array.isArray(value)) {
      if (spread !== undefined) { spread.push({ member, container, key, rest, value }); return; }
      const list = target[key];
      if (!Array.isArray(list) || list.length === 0 || tail.length === 0) { unplaced.push(member); return; }
      list.forEach((element, index) => {
        if (element === null || typeof element !== "object") list[index] = {};
        write(list, index, tail, value, member, undefined, unplaced);
      });
      return;
    }
    const list = Array.isArray(target[key]) ? target[key] as unknown[] : [];
    target[key] = list;
    value.forEach((element, index) => {
      if (tail.length === 0) { list[index] = element; return; }
      if (list[index] === undefined || list[index] === null || typeof list[index] !== "object") list[index] = {};
      write(list, index, tail, element, member, spread, unplaced);
    });
    return;
  }
  if (!rest.startsWith(addresses.member_separator)) return;
  const body = rest.slice(addresses.member_separator.length);
  const cut = [body.indexOf(addresses.member_separator), body.indexOf(addresses.array_marker)].filter((index) => index >= 0);
  const end = cut.length ? Math.min(...cut) : body.length;
  const name = body.slice(0, end);
  const next = target[key] !== null && typeof target[key] === "object" && !Array.isArray(target[key]) ? target[key] as Record<string, unknown> : {};
  target[key] = next;
  write(next, name, body.slice(end), value, member, spread, unplaced);
}

export function assemble(entries: readonly MemberValue[], slotKeys: ReadonlySet<string>, unplaced: string[] = []): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  const spread: Spread[] = [];
  for (const entry of entries) {
    if (entry.value === undefined) continue;
    const slot = slotKeyOf(entry.member, slotKeys);
    const address = requestAddress(entry.member);
    if (slot === undefined) {
      for (const inner of slotKeysWithin(entry.member, slotKeys)) {
        const value = readPath(entry.value, inner.path);
        if (value !== undefined) values[inner.key] = value;
      }
      continue;
    }
    if (address === undefined) continue;
    const slotPath = slot.slice(slot.indexOf(addresses.separator) + addresses.separator.length);
    write(values, slot, address.path.slice(slotPath.length), entry.value as JsonValue, entry.member, spread, unplaced);
  }
  for (const entry of spread) write(entry.container, entry.key, entry.rest, entry.value, entry.member, undefined, unplaced);
  return values;
}
