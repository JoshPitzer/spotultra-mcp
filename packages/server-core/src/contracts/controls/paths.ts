import type { ContractValidationContext } from "../validation/options.js";
import type { RequestDescriptor, RequestMember, ResponseDescriptor, ResponseMember } from "../model/types.js";
import { ARRAY_SUFFIX, MEMBER_SEPARATOR, RESERVED_MEMBER_NAMES, locationPrefix, memberPrefix, stripArraySuffix } from "../../shared/addresses.js";
import { PATTERNS, TYPES } from "../schema/vocabulary.js";
import { fail } from "../validation/errors.js";
import { isNonblankString, utf8Bytes } from "../validation/json.js";

function isSafeSegment(segment: string): boolean {
  return segment.length > 0 && !RESERVED_MEMBER_NAMES.has(segment) && PATTERNS.safe_name_segment.test(segment);
}

export function requireSafeControlPath(context: ContractValidationContext, value: unknown, prefix?: string): string {
  if (!isNonblankString(value) || value !== value.trim() || utf8Bytes(value) > context.limits.maxControlPathBytes) {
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

type DescriptorResolution<T> =
  | { readonly kind: "none" }
  | { readonly kind: "one"; readonly descriptor: T }
  | { readonly kind: "ambiguous" };

function resolveDescriptorReference<
  TMember extends { readonly name: string; readonly type: string; readonly items?: TDescriptor },
  TDescriptor extends { readonly type: string; readonly members?: readonly TMember[] },
>(
  members: readonly TMember[],
  segments: readonly { readonly name: string; readonly array: boolean }[],
  position: number,
): DescriptorResolution<TMember | TDescriptor> {
  const found = new Set<TMember | TDescriptor>();
  for (let last = position; last < segments.length; last += 1) {
    if (last > position && segments[last - 1]!.array) {break;}
    const name = segments.slice(position, last + 1).map((segment) => segment.name).join(MEMBER_SEPARATOR);
    const member = members.find((candidate) => candidate.name === name);
    if (member === undefined) {continue;}
    const descriptor: TMember | TDescriptor | undefined = segments[last]!.array ? (member.type === TYPES.array ? member.items : undefined) : member;
    if (descriptor === undefined) {continue;}
    if (last === segments.length - 1) {
      found.add(descriptor);
      continue;
    }
    if (descriptor.type !== TYPES.object || !("members" in descriptor) || descriptor.members === undefined) {continue;}
    const deeper = resolveDescriptorReference<TMember, TDescriptor>(descriptor.members, segments, last + 1);
    if (deeper.kind === "ambiguous") {return deeper;}
    if (deeper.kind === "one") {found.add(deeper.descriptor);}
  }
  if (found.size > 1) {return { kind: "ambiguous" };}
  const [descriptor] = found;
  return descriptor === undefined ? { kind: "none" } : { kind: "one", descriptor };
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
  if (exact.kind === "one") {return true;}

  const terminal = segments.at(-1);
  if (terminal === undefined || terminal.array) {return false;}
  for (let split = segments.length - 1; split >= 0; split -= 1) {
    const rest = segments.slice(split);
    if (rest.some((segment) => segment.array)) {break;}
    const containing = split === 0 ? members : containerMembers(members, segments.slice(0, split));
    if (containing === undefined) {continue;}
    const prefix = memberPrefix(rest.map((segment) => segment.name).join(MEMBER_SEPARATOR));
    const flattened = containing.filter((member) => member.name.startsWith(prefix));
    if (flattened.length > 0 && flattened.every((member) => member.name.slice(prefix.length).split(MEMBER_SEPARATOR).every(isSafeSegment))) {return true;}
  }
  return false;
}

function containerMembers(members: readonly RequestMember[], segments: readonly { readonly name: string; readonly array: boolean }[]): readonly RequestMember[] | undefined {
  const container = resolveDescriptorReference<RequestMember, RequestDescriptor>(members, segments, 0);
  if (container.kind !== "one" || container.descriptor.type !== TYPES.object || !("members" in container.descriptor)) {return undefined;}
  return container.descriptor.members;
}

export function responseDescriptorAt(root: ResponseDescriptor, path: string): ResponseDescriptor | ResponseMember | null {
  if (root.type !== TYPES.object || root.members === undefined) {return null;}
  const resolved = resolveDescriptorReference<ResponseMember, ResponseDescriptor>(root.members, controlSegments(path), 0);

  if (resolved.kind !== "one" || resolved.descriptor.type === TYPES.dynamic_scalar_record || resolved.descriptor.type === TYPES.discriminated_items) {
    return null;
  }
  return resolved.descriptor;
}
