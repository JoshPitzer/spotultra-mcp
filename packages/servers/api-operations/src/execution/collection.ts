import type { ResponseVariant } from "../contracts/index.js";
import { ADDRESS_ROOT, ARRAY_SUFFIX, MEMBER_SEPARATOR, RESPONSE_PREFIX, arrayItems, arrayPart, memberPrefix } from "../shared/addresses.js";
import { isObject } from "../shared/json.js";

export interface ResponseCollection {
  readonly members: readonly string[];
  readonly prefix: string;
}

export interface ItemCondition {
  readonly path: string;
  readonly equals?: unknown;
  readonly contains?: string;
}

export function responseCollection(variant: ResponseVariant): ResponseCollection | undefined {
  const derived = new Set(variant.selectablePaths
    .filter((path) => path.startsWith(RESPONSE_PREFIX) && path.includes(ARRAY_SUFFIX))
    .map((path) => path.slice(RESPONSE_PREFIX.length, path.indexOf(ARRAY_SUFFIX))));
  const path = variant.pagination?.collectionPath ?? variant.resultCollection?.collectionPath ?? (derived.size === 1 ? [...derived][0] : undefined);
  if (path === undefined) return undefined;
  return { members: path === ADDRESS_ROOT ? [] : path.split(MEMBER_SEPARATOR), prefix: memberPrefix(arrayItems(RESPONSE_PREFIX + path)) };
}

function member(value: unknown, name: string): unknown {
  return isObject(value) && Object.hasOwn(value, name) ? value[name] : undefined;
}

export function itemsOf(body: unknown, collection: ResponseCollection): readonly unknown[] | undefined {
  const found = collection.members.reduce<unknown>(member, body);
  return Array.isArray(found) ? found : undefined;
}

export function withItems(body: unknown, members: readonly string[], items: readonly unknown[]): unknown {
  const [head, ...rest] = members;
  if (head === undefined) return items;
  return { ...(isObject(body) ? body : {}), [head]: withItems(member(body, head), rest, items) };
}

function leaves(value: unknown, parts: readonly string[]): readonly unknown[] {
  const [head, ...rest] = parts;
  if (head === undefined) return Array.isArray(value) ? value : [value];
  const part = arrayPart(head);
  const found = member(value, part.name);
  if (!part.array) return leaves(found, rest);
  return Array.isArray(found) ? found.flatMap((entry) => leaves(entry, rest)) : [];
}

function text(value: unknown): string | undefined {
  return typeof value === "string" || typeof value === "number" || typeof value === "boolean" ? String(value).toLowerCase() : undefined;
}

function relative(path: string, collection: ResponseCollection): readonly string[] {
  return path.slice(collection.prefix.length).split(MEMBER_SEPARATOR);
}

export function searchablePaths(variant: ResponseVariant, collection: ResponseCollection): readonly string[] {
  const withheld = new Set(variant.credentialMaterialWithheld ?? []);
  return variant.selectablePaths.filter((path) => path.startsWith(collection.prefix) && !withheld.has(path));
}

export function matchingItems(items: readonly unknown[], collection: ResponseCollection, conditions: readonly ItemCondition[], search: string | undefined, searchable: readonly string[]): readonly unknown[] {
  const needle = search?.toLowerCase();
  const fields = searchable.map((path) => relative(path, collection));
  const tests = conditions.map((condition) => ({ parts: relative(condition.path, collection), equals: condition.equals, contains: condition.contains?.toLowerCase() }));
  return items.filter((item) => tests.every((test) => leaves(item, test.parts).some((value) => test.contains === undefined ? value === test.equals : text(value)?.includes(test.contains) === true))
    && (needle === undefined || fields.some((parts) => leaves(item, parts).some((value) => text(value)?.includes(needle) === true))));
}
