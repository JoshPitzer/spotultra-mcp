import type { RequestDescriptor, RequestMember, ResponseDescriptor, ResponseMember } from "../model/types.js";
import { ARRAY_SUFFIX, MEMBER_SEPARATOR, RESERVED_MEMBER_NAMES, locationPrefix, memberPrefix, stripArraySuffix } from "../../shared/addresses.js";
import { PATTERNS } from "../schema/vocabulary.js";
import { fail } from "../validation/errors.js";
import { isNonblankString, utf8Bytes } from "../validation/json.js";
import { bounds } from "../validation/options.js";

function isSafeSegment(segment: string): boolean {
  return segment.length > 0 && !RESERVED_MEMBER_NAMES.has(segment) && PATTERNS.safe_name_segment.test(segment);
}

export function requireSafeControlPath(value: unknown, prefix?: string): string {
  if (!isNonblankString(value) || value !== value.trim() || utf8Bytes(value) > bounds().maxControlPathBytes) {
    fail();
  }
  let path = value;
  if (prefix !== undefined) {
    const expected = locationPrefix(prefix);
    if (!path.startsWith(expected)) {
      fail();
    }
    path = path.slice(expected.length);
  }
  const segments = path.split(MEMBER_SEPARATOR);
  if (segments.length === 0 || segments.some((segment) => !isSafeSegment(stripArraySuffix(segment)))) {
    fail();
  }
  return value;
}

export function controlSegments(path: string): readonly { readonly name: string; readonly array: boolean }[] {
  return path.split(MEMBER_SEPARATOR).map((segment) => Object.freeze({
    name: stripArraySuffix(segment),
    array: segment.endsWith(ARRAY_SUFFIX),
  }));
}

export type DescriptorResolution<T> =
  | { readonly kind: "none" }
  | { readonly kind: "one"; readonly descriptor: T }
  | { readonly kind: "ambiguous" };

export function resolveDescriptorReference<
  TMember extends { readonly name: string; readonly type: string; readonly items?: TDescriptor },
  TDescriptor extends { readonly type: string; readonly members?: readonly TMember[] },
>(
  members: readonly TMember[],
  segments: readonly { readonly name: string; readonly array: boolean }[],
  position: number,
): DescriptorResolution<TMember | TDescriptor> {
  const segment = segments[position];
  if (segment === undefined) {return { kind: "none" };}

  let structured: DescriptorResolution<TMember | TDescriptor> = { kind: "none" };
  const structuredMember = members.find((member) => member.name === segment.name);
  if (structuredMember !== undefined) {
    let descriptor: TMember | TDescriptor = structuredMember;
    if (segment.array) {
      if (structuredMember.type === "array" && structuredMember.items !== undefined) {
        descriptor = structuredMember.items;
      } else {
        descriptor = undefined as never;
      }
    }
    if (descriptor !== undefined) {
      if (position === segments.length - 1) {
        structured = { kind: "one", descriptor };
      } else if (descriptor.type === "object" && "members" in descriptor && descriptor.members !== undefined) {
        structured = resolveDescriptorReference(descriptor.members, segments, position + 1);
      }
    }
  }
  if (structured.kind === "ambiguous") {return structured;}

  let flattened: TMember | undefined;
  const remaining = segments.slice(position);
  if (remaining.length > 1 && remaining.every((candidate) => !candidate.array)) {
    const flattenedName = remaining.map((candidate) => candidate.name).join(MEMBER_SEPARATOR);
    flattened = members.find((member) => member.name === flattenedName);
  }

  if (structured.kind === "one" && flattened !== undefined && structured.descriptor !== flattened) {
    return { kind: "ambiguous" };
  }
  if (structured.kind === "one") {return structured;}
  return flattened === undefined ? { kind: "none" } : { kind: "one", descriptor: flattened };
}

export function requestDescriptorAt(
  members: readonly RequestMember[],
  path: string,
): RequestDescriptor | RequestMember | null {
  const resolved = resolveDescriptorReference<RequestMember, RequestDescriptor>(members, controlSegments(path), 0);
  return resolved.kind === "one" ? resolved.descriptor : null;
}

export function requiredWrapperResolves(
  members: readonly RequestMember[],
  path: string,
): boolean {
  const segments = controlSegments(path);
  const exact = resolveDescriptorReference<RequestMember, RequestDescriptor>(members, segments, 0);
  if (exact.kind === "ambiguous") {return false;}
  if (exact.kind === "one") {
    return exact.descriptor.type === "object" || exact.descriptor.type === "array";
  }

  const terminal = segments.at(-1);
  if (terminal === undefined || terminal.array) {return false;}
  let containingMembers = members;
  if (segments.length > 1) {
    const container = resolveDescriptorReference<RequestMember, RequestDescriptor>(members, segments.slice(0, -1), 0);
    if (
      container.kind !== "one" ||
      container.descriptor.type !== "object" ||
      !("members" in container.descriptor) ||
      container.descriptor.members === undefined
    ) {
      return false;
    }
    containingMembers = container.descriptor.members;
  }

  if (containingMembers.some((member) => member.name === terminal.name)) {return false;}
  const prefix = memberPrefix(terminal.name);
  let found = false;
  for (const member of containingMembers) {
    if (!member.name.startsWith(prefix)) {continue;}
    const suffix = member.name.slice(prefix.length);
    const suffixSegments = suffix.split(MEMBER_SEPARATOR);
    if (suffix.length === 0 || suffixSegments.some((segment) => !isSafeSegment(segment))) {
      return false;
    }
    found = true;
  }
  return found;
}

export function responseDescriptorAt(root: ResponseDescriptor, path: string): ResponseDescriptor | ResponseMember | null {
  if (root.type !== "object" || root.members === undefined) {return null;}
  const resolved = resolveDescriptorReference<ResponseMember, ResponseDescriptor>(root.members, controlSegments(path), 0);

  if (resolved.kind !== "one" || resolved.descriptor.type === "dynamic_scalar_record") {
    return null;
  }
  return resolved.descriptor;
}
