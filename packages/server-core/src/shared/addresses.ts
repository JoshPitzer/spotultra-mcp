import { shared } from "./config.js";
import { isObject } from "./json.js";

const { addresses } = shared;

export const LOCATIONS = addresses.locations;

export const LOCATION_SEPARATOR = addresses.location_separator;

export const MEMBER_SEPARATOR = addresses.member_separator;

export const ARRAY_SUFFIX = addresses.array_suffix;

const INDEX_OPEN = addresses.index_open;

const INDEX_CLOSE = addresses.index_close;

export const ADDRESS_ROOT = addresses.root;

export const RESERVED_MEMBER_NAMES: ReadonlySet<string> = new Set(addresses.reserved_member_names);

export function address(location: string, path: string): string {
  return `${location}${LOCATION_SEPARATOR}${path}`;
}

export function locationPrefix(location: string): string {
  return address(location, "");
}

export function memberPath(prefix: string, name: string): string {
  return `${prefix}${MEMBER_SEPARATOR}${name}`;
}

export function memberPrefix(path: string): string {
  return memberPath(path, "");
}

export function arrayItems(path: string): string {
  return `${path}${ARRAY_SUFFIX}`;
}

export function indexPrefix(path: string): string {
  return `${path}${INDEX_OPEN}`;
}

export function indexPath(path: string, index: number): string {
  return `${indexPrefix(path)}${index}${INDEX_CLOSE}`;
}

export function slotPath(address: string): string {
  return address.slice(address.indexOf(LOCATION_SEPARATOR) + LOCATION_SEPARATOR.length);
}

export function parentPath(path: string): string | undefined {
  const end = path.lastIndexOf(MEMBER_SEPARATOR);
  return end < 0 ? undefined : path.slice(0, end);
}

export function leafName(path: string): string {
  return path.slice(path.lastIndexOf(MEMBER_SEPARATOR) + MEMBER_SEPARATOR.length);
}

export function isUnder(path: string, outer: string): boolean {
  return path === outer || path.startsWith(memberPrefix(outer)) || path.startsWith(arrayItems(outer));
}

export function addressesOverlap(left: string, right: string): boolean {
  return left === right || left.startsWith(memberPrefix(right)) || right.startsWith(memberPrefix(left)) || left.startsWith(indexPrefix(right)) || right.startsWith(indexPrefix(left));
}

export function stripArraySuffix(segment: string): string {
  return segment.endsWith(ARRAY_SUFFIX) ? segment.slice(0, segment.length - ARRAY_SUFFIX.length) : segment;
}

export function arrayContext(path: string): string {
  const end = path.lastIndexOf(ARRAY_SUFFIX);
  return path.slice(0, end < 0 ? 0 : end + ARRAY_SUFFIX.length);
}

export function arrayPart(part: string): { array: boolean; name: string } {
  return { array: part.endsWith(ARRAY_SUFFIX), name: stripArraySuffix(part) };
}

export function ownMember(value: unknown, name: string): unknown {
  return isObject(value) && Object.hasOwn(value, name) ? value[name] : undefined;
}

export function valuesAt(value: unknown, parts: readonly string[]): readonly unknown[] {
  const [head, ...rest] = parts;
  if (head === undefined) return Array.isArray(value) ? value : [value];
  const part = arrayPart(head);
  const found = ownMember(value, part.name);
  if (!part.array) return valuesAt(found, rest);
  return Array.isArray(found) ? found.flatMap((entry) => valuesAt(entry, rest)) : [];
}

export function listAddress(path: string): boolean {
  return path.split(MEMBER_SEPARATOR).some((part) => arrayPart(part).array);
}

export function addressValue(value: unknown, path: string): unknown {
  return valueAt(value, path.split(MEMBER_SEPARATOR));
}

export function addressValues(value: unknown, path: string): readonly unknown[] {
  return valuesAt(value, path.split(MEMBER_SEPARATOR));
}

export interface PathTest {
  readonly parts: readonly string[];
  readonly test: (value: unknown) => boolean;
}

export function valueAt(value: unknown, parts: readonly string[]): unknown {
  return parts.reduce<unknown>(ownMember, value);
}

export function allMet(value: unknown, tests: readonly PathTest[]): boolean {
  const groups = new Map<string, { readonly array: readonly string[]; readonly tests: PathTest[] }>();
  for (const entry of tests) {
    const at = entry.parts.findIndex((part) => arrayPart(part).array);
    if (at < 0) {
      if (!entry.test(valueAt(value, entry.parts))) return false;
      continue;
    }
    const head = entry.parts.slice(0, at + 1);
    const key = head.join(MEMBER_SEPARATOR);
    const group = groups.get(key) ?? { array: [...head.slice(0, -1), arrayPart(head[at]!).name], tests: [] };
    group.tests.push({ parts: entry.parts.slice(at + 1), test: entry.test });
    groups.set(key, group);
  }
  for (const group of groups.values()) {
    const elements = valueAt(value, group.array);
    if (!Array.isArray(elements) || !elements.some((element) => allMet(element, group.tests))) return false;
  }
  return true;
}

export const ARRAY_MEMBER_PREFIX = memberPrefix(ARRAY_SUFFIX);

export const ROOT_ITEMS = arrayItems(ADDRESS_ROOT);

export const ROOT_ITEMS_PREFIX = memberPrefix(ROOT_ITEMS);

export const BODY_PREFIX = locationPrefix(LOCATIONS.body);

export const BODY_ROOT = address(LOCATIONS.body, ADDRESS_ROOT);

export const RESPONSE_PREFIX = locationPrefix(LOCATIONS.response);

export const RESPONSE_ROOT = address(LOCATIONS.response, ADDRESS_ROOT);

export const RESPONSE_ROOT_ITEMS = address(LOCATIONS.response, ROOT_ITEMS);

export const LOCATION_BINDING_PREFIX = locationPrefix(LOCATIONS.location);

export const RESPONSE_HEADER_PREFIX = locationPrefix(LOCATIONS.response_header);
