import { isObject, isUnder, readPath, requestAddress, requestMember, shared, slotKeyOf, slotKeysWithin, sourcesConfig, type JsonValue } from "@spotultra/server-core";

const { addresses } = sourcesConfig;

export class FileReference {
  constructor(readonly path: string, readonly fill?: Readonly<Record<string, string>>) {}
}

interface FileNames {
  readonly key: string;
  readonly fill: string;
}

function holdsFile(value: unknown): boolean {
  if (value instanceof FileReference) return true;
  if (Array.isArray(value)) return value.some(holdsFile);
  return value !== null && typeof value === "object" && Object.values(value).some(holdsFile);
}

function asReferences(value: unknown, names: FileNames): unknown {
  if (value instanceof FileReference) return { [names.key]: value.path, ...(value.fill === undefined ? {} : { [names.fill]: value.fill }) };
  if (Array.isArray(value)) return value.map((entry) => asReferences(entry, names));
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([name, entry]) => [name, asReferences(entry, names)]));
}

export function splitFiles(values: Readonly<Record<string, unknown>>, names: FileNames): { readonly values: Record<string, unknown>; readonly from_file?: Record<string, unknown> } {
  const plain: Record<string, unknown> = {};
  const files: Record<string, unknown> = {};
  for (const [slot, value] of Object.entries(values)) {
    if (holdsFile(value)) files[slot] = asReferences(value, names);
    else plain[slot] = value;
  }
  return Object.keys(files).length ? { values: plain, from_file: files } : { values: plain };
}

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
      if (element === undefined) return;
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

export function placed(target: Readonly<Record<string, unknown>>, path: readonly string[], value: unknown): Record<string, unknown> {
  const [head, ...rest] = path;
  const inner = target[head!];
  return { ...target, [head!]: rest.length ? placed(isObject(inner) ? inner as Record<string, unknown> : {}, rest, value) : value };
}

export function unindexed(path: string): string {
  const { index_open: open, index_close: close } = shared.addresses;
  return path.split(open).map((part, at) => at === 0 ? part : part.slice(part.indexOf(close))).join(open);
}

export function violationMember(violation: Readonly<Record<string, unknown>>): string | undefined {
  const { key, path } = violation;
  if (typeof key !== "string") return undefined;
  return requestMember(typeof path === "string" ? key.slice(0, key.indexOf(addresses.separator) + addresses.separator.length) + unindexed(path) : key);
}

export function ownViolations<T extends Readonly<Record<string, unknown>>>(violations: readonly T[], substituted: Iterable<string>, slotKeys: ReadonlySet<string>, placed: Iterable<string> = []): T[] {
  const stood = new Set([...substituted].flatMap((member) => [slotKeyOf(member, slotKeys) ?? member, ...slotKeysWithin(member, slotKeys).map((inner) => inner.key)]));
  const held = [...placed].flatMap((member) => { const address = requestAddress(member); return address === undefined ? [] : [address.path]; });
  return violations.filter((violation) => !stood.has(String(violation.key ?? "")) && !held.some((path) => [String(violation.path ?? ""), unindexed(String(violation.path ?? ""))].some((found) => isUnder(found, path))));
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
