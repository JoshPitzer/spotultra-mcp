import type { DiscriminatorDefinition, EtagConcurrencyPolicy, RequestBodySection, RequestDescriptor, RequestMember, RequestSection, RequiredWrapper, ResponseVariant, UnsupportedCredentialInput } from "../model/types.js";
import { BODY_PREFIX, BODY_ROOT, LOCATIONS, RESPONSE_PREFIX, RESPONSE_ROOT, address, arrayItems, memberPath, memberPrefix } from "../../shared/addresses.js";
import { fail } from "../validation/errors.js";

export function pathsOverlap(left: string, right: string): boolean {
  return left === right || left.startsWith(memberPrefix(right)) || right.startsWith(memberPrefix(left));
}

export function requestMemberPaths(members: readonly RequestMember[], prefix = ""): readonly string[] {
  const paths: string[] = [];
  for (const member of members) {
    const path = prefix.length === 0 ? member.name : memberPath(prefix, member.name);
    paths.push(path);
    const nested = member.type === "object" ? member.members : member.type === "array" && member.items?.type === "object" ? member.items.members : undefined;
    if (nested !== undefined) {
      paths.push(...requestMemberPaths(nested, member.type === "array" ? arrayItems(path) : path));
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
  const credentialAlways = inheritedAlways || sensitivity?.when === "always";

  const opaqueBinding = (descriptor as RequestMember).credentialInput?.mode === "opaque_binding";
  if (!inheritedAlways && sensitivity?.when === "always") {
    if (!opaqueBinding) {
      unsupported.push(Object.freeze({ path, required, supported: false as const }));
    }
  } else if (!inheritedAlways && sensitivity?.when === "uri_has_userinfo_or_query") {
    conditional.push(path);
  }
  if (credentialAlways) {
    return;
  }
  if (descriptor.type === "array" && descriptor.items !== undefined) {
    collectRequestCredentialDescriptor(descriptor.items, arrayItems(path), required, unsupported, conditional);
  }
  if (descriptor.type === "object" && descriptor.members !== undefined) {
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
    } else if (body.root.type === "object") {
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
    if (variant.lifecycle.kind === "accepted_with_reconciliation_read") {
      const reads = variant.lifecycle.reads !== undefined ? variant.lifecycle.reads : [variant.lifecycle.read];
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
