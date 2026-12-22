import type { ResponseVariant } from "../contracts/index.js";
import { ADDRESS_ROOT, ARRAY_SUFFIX, MEMBER_SEPARATOR, RESPONSE_PREFIX, arrayItems, memberPrefix, ownMember, valuesAt } from "../shared/addresses.js";
import { isObject } from "../shared/json.js";
import { declaredNames, looselyNamed, matchedMember } from "../shared/members.js";

export interface ResponseCollection {
  readonly members: readonly string[];
  readonly prefix: string;
  readonly aliases?: readonly string[];
  readonly declared?: readonly string[];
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
  const members = path === ADDRESS_ROOT ? [] : path.split(MEMBER_SEPARATOR);
  const aliases = members.length === 1 ? variant.root?.members?.find((member) => member.name === path)?.aliases ?? [] : [];
  const declared = members.length === 1 ? declaredNames(variant.root?.members ?? []) : undefined;
  return { members, prefix: memberPrefix(arrayItems(RESPONSE_PREFIX + path)), aliases, ...(declared === undefined ? {} : { declared }) };
}

function collectionNames(collection: ResponseCollection): readonly string[] {
  return [...collection.members.slice(0, 1), ...collection.aliases ?? []];
}

export function collectionKey(key: string, collection: ResponseCollection, loose: boolean): boolean {
  const names = collectionNames(collection);
  return names.includes(key) || loose && collection.declared !== undefined && looselyNamed(key, names, new Set(collection.declared));
}

export function collectionHead(body: unknown, collection: ResponseCollection): string | undefined {
  const [declared] = collection.members;
  if (declared === undefined) return undefined;
  const match = matchedMember(body, collectionNames(collection), new Set(collection.declared ?? (isObject(body) ? Object.keys(body) : [])));
  return match.ambiguous ? undefined : match.name ?? declared;
}

export function itemsOf(body: unknown, collection: ResponseCollection): readonly unknown[] | undefined {
  const [, ...rest] = collection.members;
  const head = collectionHead(body, collection);
  const found = collection.members.length === 0 ? body : head === undefined ? undefined : rest.reduce<unknown>(ownMember, ownMember(body, head));
  return Array.isArray(found) ? found : undefined;
}

export function withItems(body: unknown, collection: ResponseCollection, items: readonly unknown[]): unknown {
  const [declared, ...rest] = collection.members;
  if (declared === undefined) return items;
  const head = collectionHead(body, collection) ?? declared;
  const kept = isObject(body) ? Object.fromEntries(Object.entries(body).filter(([name]) => name === declared || name !== head && !collection.aliases?.includes(name))) : {};
  return { ...kept, [declared]: nestedItems(ownMember(body, head), rest, items) };
}

function nestedItems(body: unknown, members: readonly string[], items: readonly unknown[]): unknown {
  const [head, ...rest] = members;
  if (head === undefined) return items;
  return { ...(isObject(body) ? body : {}), [head]: nestedItems(ownMember(body, head), rest, items) };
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

export function valueMeets(value: unknown, condition: Pick<ItemCondition, "equals" | "contains">): boolean {
  return condition.contains === undefined ? value === condition.equals : text(value)?.includes(condition.contains.toLowerCase()) === true;
}

export function matchingItems(items: readonly unknown[], collection: ResponseCollection, conditions: readonly ItemCondition[], search: string | undefined, searchable: readonly string[]): readonly unknown[] {
  const fields = searchable.map((path) => relative(path, collection));
  const tests = conditions.map((condition) => ({ parts: relative(condition.path, collection), condition }));
  return items.filter((item) => tests.every((test) => valuesAt(item, test.parts).some((value) => valueMeets(value, test.condition)))
    && (search === undefined || fields.some((parts) => valuesAt(item, parts).some((value) => valueMeets(value, { contains: search })))));
}
