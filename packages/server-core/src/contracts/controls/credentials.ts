import type { DiscriminatorDefinition, EtagConcurrencyPolicy, MemberGroup, RequestBodySection, RequestDescriptor, RequestMember, RequestSection, RequiredWrapper, ResponseLifecycle, ResponseVariant, SqlTokenField, SqlTokenSet, UnsupportedCredentialInput } from "../model/types.js";
import { BODY_PREFIX, BODY_ROOT, LOCATIONS, RESPONSE_PREFIX, RESPONSE_ROOT, address, arrayItems, memberPath, memberPrefix } from "../../shared/addresses.js";
import { contractsConfig } from "../config.js";
import { TYPES } from "../schema/vocabulary.js";
import { fail } from "../validation/errors.js";

const { lifecycle_kinds: LIFECYCLE, sensitivity: SENSITIVITY } = contractsConfig.grammar;

export function pathsOverlap(left: string, right: string): boolean {
  return left === right || left.startsWith(memberPrefix(right)) || right.startsWith(memberPrefix(left));
}

export function requestMemberPaths(members: readonly RequestMember[], prefix = ""): readonly string[] {
  const paths: string[] = [];
  for (const member of members) {
    const path = prefix.length === 0 ? member.name : memberPath(prefix, member.name);
    paths.push(path);
    const nested = member.type === TYPES.object ? member.members : member.type === TYPES.array && member.items?.type === TYPES.object ? member.items.members : undefined;
    if (nested !== undefined) {
      paths.push(...requestMemberPaths(nested, member.type === TYPES.array ? arrayItems(path) : path));
    }
  }
  return paths;
}

export function collectRequestCredentialDescriptor(
  descriptor: RequestDescriptor,
  path: string,
  required: boolean,
  unsupported: UnsupportedCredentialInput[],
  conditional: string[],
  inheritedAlways = false,
): void {
  const sensitivity = descriptor.sensitivity;
  const credentialAlways = inheritedAlways || sensitivity?.when === SENSITIVITY.when.always;

  const opaqueBinding = (descriptor as RequestMember).credentialInput !== undefined;
  if (!inheritedAlways && sensitivity?.when === SENSITIVITY.when.always) {
    if (!opaqueBinding) {
      unsupported.push(Object.freeze({ path, required, supported: false as const }));
    }
  } else if (!inheritedAlways && sensitivity?.when === SENSITIVITY.when.uri_has_userinfo_or_query) {
    conditional.push(path);
  }
  if (credentialAlways) {
    return;
  }
  if (descriptor.type === TYPES.array && descriptor.items !== undefined) {
    collectRequestCredentialDescriptor(descriptor.items, arrayItems(path), required, unsupported, conditional);
  }
  if (descriptor.type === TYPES.object && descriptor.members !== undefined) {
    for (const member of descriptor.members) {
      collectRequestCredentialDescriptor(
        member,
        memberPath(path, member.name),
        required && member.required,
        unsupported,
        conditional,
      );
    }
  }
}

export function compileRequestCredentialPaths(
  pathParameters: RequestSection | null,
  queryParameters: RequestSection | null,
  headerParameters: RequestSection | null,
  body: RequestBodySection | null,
): {
  readonly unsupported: readonly UnsupportedCredentialInput[];
  readonly conditional: readonly string[];
} {
  const unsupported: UnsupportedCredentialInput[] = [];
  const conditional: string[] = [];
  const collect = (location: string, section: RequestSection | null): void => {
    for (const member of section?.members ?? []) {
      collectRequestCredentialDescriptor(member, address(location, member.name), member.required, unsupported, conditional);
    }
  };
  collect(LOCATIONS.path, pathParameters);
  collect(LOCATIONS.query, queryParameters);
  collect(LOCATIONS.header, headerParameters);
  if (body !== null) {
    if (body.root.sensitivity !== undefined) {
      collectRequestCredentialDescriptor(body.root, BODY_ROOT, body.required, unsupported, conditional);
    } else if (body.root.type === TYPES.object) {
      for (const member of body.members ?? []) {
        collectRequestCredentialDescriptor(member, address(LOCATIONS.body, member.name), body.required && member.required, unsupported, conditional);
      }
    } else {
      collectRequestCredentialDescriptor(body.root, BODY_ROOT, body.required, unsupported, conditional);
    }
  }
  unsupported.sort((left, right) => left.path.localeCompare(right.path));
  conditional.sort((left, right) => left.localeCompare(right));
  return Object.freeze({ unsupported: Object.freeze(unsupported), conditional: Object.freeze(conditional) });
}

function rootCovers(candidate: string, path: string): boolean {
  return candidate === BODY_ROOT && path.startsWith(BODY_PREFIX) ||
    candidate === RESPONSE_ROOT && path.startsWith(RESPONSE_PREFIX);
}

export function credentialPathOverlaps(paths: readonly string[], path: string): boolean {
  return paths.some((candidate) => pathsOverlap(candidate, path) || rootCovers(candidate, path));
}

export function credentialPathContains(paths: readonly string[], path: string): boolean {
  return paths.some((candidate) => candidate === path || path.startsWith(memberPrefix(candidate)) || rootCovers(candidate, path));
}

export function validateCredentialControls(
  requestCredentialPaths: readonly string[],
  responseVariants: readonly ResponseVariant[],
  requestDiscriminators: readonly DiscriminatorDefinition[],
  requiredWrappers: readonly RequiredWrapper[],
  memberGroups: readonly MemberGroup[],
  concurrency: EtagConcurrencyPolicy | null,
): void {
  for (const definition of requestDiscriminators) {
    if (credentialPathOverlaps(requestCredentialPaths, address(LOCATIONS.body, definition.path))) {
      fail();
    }
  }
  for (const wrapper of requiredWrappers) {
    if (credentialPathContains(requestCredentialPaths, address(LOCATIONS.body, wrapper.path))) {
      fail();
    }
  }
  for (const member of memberGroups.flatMap((group) => group.members)) {
    if (credentialPathContains(requestCredentialPaths, address(LOCATIONS.body, member))) {
      fail();
    }
  }
  for (const variant of responseVariants) {
    const withheld = variant.credentialMaterialWithheld ?? [];
    for (const definition of variant.discriminators ?? []) {
      if (credentialPathOverlaps(withheld, address(LOCATIONS.response, definition.path))) {
        fail();
      }
    }
    const pagination = variant.pagination;
    if (pagination !== undefined) {
      const responseControls = [
        pagination.collectionPath,
        pagination.continuationUriPath,
        pagination.continuationTokenPath,
      ].filter((value): value is string => value !== undefined);
      if (responseControls.some((path) => credentialPathOverlaps(withheld, address(LOCATIONS.response, path)))) {
        fail();
      }
      const target = pagination.tokenQueryParameter === undefined
        ? pagination.tokenBodyMember === undefined ? undefined : address(LOCATIONS.body, pagination.tokenBodyMember)
        : address(LOCATIONS.query, pagination.tokenQueryParameter);
      if (target !== undefined && credentialPathOverlaps(requestCredentialPaths, target)) {
        fail();
      }
    }
    if (variant.lifecycle.kind === LIFECYCLE.accepted_with_reconciliation_read) {
      const lifecycle = variant.lifecycle as Extract<ResponseLifecycle, { readonly kind: "accepted_with_reconciliation_read" }>;
      const reads = lifecycle.reads !== undefined ? lifecycle.reads : [lifecycle.read];
      for (const read of reads) {
        for (const binding of read.bindings) {
          if (credentialPathOverlaps(requestCredentialPaths, binding.from)) {
            fail();
          }
        }
      }
    }
  }
  if (concurrency !== null) {
    for (const binding of concurrency.read.bindings) {
      if (credentialPathOverlaps(requestCredentialPaths, binding.from)) {
        fail();
      }
    }
    const apply = address(concurrency.apply.location, concurrency.apply.name);
    if (credentialPathOverlaps(requestCredentialPaths, apply)) {
      fail();
    }
  }
}

function declaredTokens(descriptor: RequestDescriptor): number {
  const own = (descriptor as RequestMember).credentialInput?.sqlToken === undefined ? 0 : 1;
  const items = descriptor.items === undefined ? 0 : declaredTokens(descriptor.items);
  return own + items + (descriptor.members ?? []).reduce((total, member) => total + declaredTokens(member), 0);
}

function scalarFits(member: RequestMember | undefined, value: SqlTokenSet["value"]): boolean {
  if (member === undefined || member.credentialInput !== undefined) return false;
  if (member.type === TYPES.boolean) return typeof value === "boolean";
  if (member.type === TYPES.string) return typeof value === "string";
  if (member.type === TYPES.integer) return typeof value === "number" && Number.isSafeInteger(value);
  if (member.type === TYPES.number) return typeof value === "number";
  return false;
}

function sqlTokenField(slot: string, within: string | undefined, member: RequestMember, siblings: readonly RequestMember[]): SqlTokenField {
  const declaration = member.credentialInput!.sqlToken!;
  const named = new Map(siblings.map((sibling) => [sibling.name, sibling]));
  for (const set of declaration.sets) if (set.member === member.name || !scalarFits(named.get(set.member), set.value)) fail();
  for (const name of declaration.absent) if (name === member.name || !named.has(name) || declaration.sets.some((set) => set.member === name)) fail();
  for (const name of declaration.present) if (name === member.name || !named.has(name) || named.get(name)!.credentialInput !== undefined || declaration.sets.some((set) => set.member === name) || declaration.absent.includes(name)) fail();
  return Object.freeze({ slot, ...(within === undefined ? {} : { within }), mode: member.credentialInput!.mode, maxDecodedBytes: member.credentialInput!.maxDecodedBytes, declaration });
}

export function compileSqlTokenFields(
  pathParameters: RequestSection | null,
  queryParameters: RequestSection | null,
  headerParameters: RequestSection | null,
  body: RequestBodySection | null,
): readonly SqlTokenField[] {
  const outside = [pathParameters, queryParameters, headerParameters].reduce((total, section) => total + (section?.members ?? []).reduce((sum, member) => sum + declaredTokens(member), 0), 0);
  if (outside > 0) fail();
  if (body === null) return Object.freeze([]);
  const members = body.members ?? body.root.members ?? [];
  const declared = declaredTokens(body.root) + (body.members === undefined ? 0 : body.members.reduce((total, member) => total + declaredTokens(member), 0));
  const fields: SqlTokenField[] = [];
  for (const member of members) {
    if (member.credentialInput?.sqlToken !== undefined) fields.push(sqlTokenField(member.name, undefined, member, members));
    const items = member.type === TYPES.array && member.items?.type === TYPES.object ? member.items.members ?? [] : [];
    for (const item of items) if (item.credentialInput?.sqlToken !== undefined) fields.push(sqlTokenField(member.name, item.name, item, items));
  }
  if (fields.length !== declared) fail();
  return Object.freeze(fields);
}

export function sqlTokenPaths(fields: readonly SqlTokenField[]): readonly string[] {
  return fields.map((field) => address(LOCATIONS.body, field.within === undefined ? field.slot : memberPath(arrayItems(field.slot), field.within)));
}
