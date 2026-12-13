import { sourcesConfig } from "./config.js";
import { shared } from "../shared/config.js";

const { addresses } = sourcesConfig;
const sections: Readonly<Record<string, string>> = addresses.request_sections;

interface RequestAddress {
  readonly section: string;
  readonly location: string;
  readonly path: string;
}

export function requestAddress(member: string): RequestAddress | undefined {
  if (!member.includes(addresses.separator)) return undefined;
  const { section, path } = addressParts(member);
  const location = sections[section];
  return Object.hasOwn(sections, section) && location !== undefined ? { section, location, path } : undefined;
}

export function requestMember(key: string): string {
  const { section: location, path } = addressParts(key);
  const section = Object.entries(sections).find(([, mapped]) => mapped === location)?.[0] ?? location;
  return section + addresses.separator + path;
}

export function slotKeyOf(member: string, slotKeys: ReadonlySet<string>): string | undefined {
  const address = requestAddress(member);
  if (address === undefined) return undefined;
  let path = address.path.split(addresses.array_marker)[0] ?? "";
  for (;;) {
    const key = address.location + addresses.separator + path;
    if (slotKeys.has(key)) return key;
    const cut = path.lastIndexOf(addresses.member_separator);
    if (cut < 0) return undefined;
    path = path.slice(0, cut);
  }
}

export function slotKeysWithin(member: string, slotKeys: ReadonlySet<string>): readonly { readonly key: string; readonly path: readonly string[] }[] {
  const address = requestAddress(member);
  if (address === undefined) return [];
  const prefix = address.location + addresses.separator + address.path + addresses.member_separator;
  return [...slotKeys].filter((key) => key.startsWith(prefix)).map((key) => ({ key, path: key.slice(prefix.length).split(addresses.member_separator) }));
}

export function isUnder(member: string, input: string): boolean {
  return member === input || member.startsWith(input + addresses.member_separator) || member.startsWith(input + addresses.array_marker);
}

export function memberWithin(slotKey: string, member: string): readonly string[] {
  const address = requestAddress(member);
  if (address === undefined) return [];
  const slotPath = slotKey.slice(slotKey.indexOf(addresses.separator) + addresses.separator.length);
  const rest = address.path.slice(slotPath.length);
  return rest.split(addresses.member_separator).filter((segment) => segment.length > 0);
}

function responsePath(member: string): string | undefined {
  const prefix = addresses.response_section + addresses.separator;
  return member.startsWith(prefix) ? member.slice(prefix.length) : undefined;
}

export function collectionPath(records: string): readonly string[] | undefined {
  const path = responsePath(records);
  if (path === undefined || !path.endsWith(addresses.array_marker)) return undefined;
  const body = path.slice(0, path.length - addresses.array_marker.length);
  return body === addresses.root ? [] : body.split(addresses.member_separator);
}

export function recordMemberPath(records: string, member: string): readonly string[] | undefined {
  const prefix = records + addresses.member_separator;
  if (!member.startsWith(prefix)) return undefined;
  return member.slice(prefix.length).split(addresses.member_separator);
}

export function shortMember(records: string, member: string): string {
  const prefix = records + addresses.member_separator;
  return member.startsWith(prefix) ? member.slice(prefix.length) : member;
}

export function selectedRecord(record: unknown, records: string, select: readonly string[]): unknown {
  if (select.length === 0) return record;
  const output: Record<string, unknown> = {};
  for (const member of select) {
    const path = recordMemberPath(records, member);
    if (path === undefined) continue;
    const end = path.findIndex((segment) => segment.endsWith(addresses.array_marker));
    const kept = end < 0 ? path : [...path.slice(0, end), path[end]!.slice(0, path[end]!.length - addresses.array_marker.length)];
    const value = readPath(record, kept);
    if (value === undefined) continue;
    let target = output;
    for (const segment of kept.slice(0, -1)) {
      const next = target[segment];
      target = next !== null && typeof next === "object" && !Array.isArray(next) ? next as Record<string, unknown> : (target[segment] = {}) as Record<string, unknown>;
    }
    target[kept.at(-1)!] = value;
  }
  return output;
}

export function readPath(value: unknown, path: readonly string[]): unknown {
  let current: unknown = value;
  for (const segment of path) {
    if (current === null || typeof current !== "object" || Array.isArray(current) || !Object.hasOwn(current, segment)) return undefined;
    current = (current as Readonly<Record<string, unknown>>)[segment];
  }
  return current;
}

export function queryMember(name: string): string {
  return requestMember(shared.addresses.locations.query + addresses.separator + name);
}

export function addressParts(address: string): { readonly section: string; readonly path: string } {
  const at = address.indexOf(addresses.separator);
  if (at < 0) return { section: "", path: address };
  return { section: address.slice(0, at), path: address.slice(at + addresses.separator.length) };
}

export function headerValue(headers: Readonly<Record<string, string>> | undefined, name: string): string | undefined {
  return headers?.[name.toLowerCase()];
}

export function isReturnedAddress(address: string): boolean {
  const { section } = addressParts(address);
  return section === addresses.response_section || section === addresses.header_section;
}

export function returnedValue(body: unknown, address: string, header: (name: string) => unknown): unknown {
  const { section, path } = addressParts(address);
  if (section === addresses.response_section) return readPath(body, path.split(addresses.member_separator));
  return section === addresses.header_section ? header(path) : undefined;
}

export function isArrayMember(member: string): boolean {
  return member.includes(addresses.array_marker);
}

export function memberName(member: string): string {
  const address = requestAddress(member);
  const path = address?.path ?? member;
  const parts = path.split(addresses.member_separator);
  return parts[parts.length - 1] ?? path;
}
