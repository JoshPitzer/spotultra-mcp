import { shared } from "./config.js";

const { addresses } = shared;

export const LOCATIONS = addresses.locations;

export const LOCATION_SEPARATOR = addresses.location_separator;

export const MEMBER_SEPARATOR = addresses.member_separator;

export const ARRAY_SUFFIX = addresses.array_suffix;

export const INDEX_OPEN = addresses.index_open;

export const INDEX_CLOSE = addresses.index_close;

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

export function stripArraySuffix(segment: string): string {
  return segment.endsWith(ARRAY_SUFFIX) ? segment.slice(0, segment.length - ARRAY_SUFFIX.length) : segment;
}

export function arrayPart(part: string): { array: boolean; name: string } {
  return { array: part.endsWith(ARRAY_SUFFIX), name: stripArraySuffix(part) };
}

export const ROOT_ITEMS = arrayItems(ADDRESS_ROOT);

export const ROOT_ITEMS_PREFIX = memberPrefix(ROOT_ITEMS);

export const BODY_PREFIX = locationPrefix(LOCATIONS.body);

export const BODY_ROOT = address(LOCATIONS.body, ADDRESS_ROOT);

export const RESPONSE_PREFIX = locationPrefix(LOCATIONS.response);

export const RESPONSE_ROOT = address(LOCATIONS.response, ADDRESS_ROOT);

export const RESPONSE_ROOT_ITEMS = address(LOCATIONS.response, ROOT_ITEMS);

export const LOCATION_BINDING_PREFIX = locationPrefix(LOCATIONS.location);
