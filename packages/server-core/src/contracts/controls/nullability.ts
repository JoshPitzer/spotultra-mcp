import type { ContractValidationContext } from "../validation/options.js";
import { controlSegments, requireSafeControlPath } from "./paths.js";
import type { ResponseDescriptor, ResponseMember } from "../model/types.js";
import { ADDRESS_ROOT, LOCATIONS, MEMBER_SEPARATOR, ROOT_ITEMS, ROOT_ITEMS_PREFIX, address, indexPrefix, memberPrefix } from "../../shared/addresses.js";
import { TYPES } from "../schema/vocabulary.js";
import { fail } from "../validation/errors.js";
import { compareUtf8, isPlainJsonArray } from "../validation/json.js";

export type NullableContainerResolution = "none" | "one" | "ambiguous";

export function mergeNullableContainerResolution(
  left: NullableContainerResolution,
  right: NullableContainerResolution,
): NullableContainerResolution {
  if (left === "ambiguous" || right === "ambiguous" || left === "one" && right === "one") {
    return "ambiguous";
  }
  return left === "one" || right === "one" ? "one" : "none";
}

export function resolveNullableContainerInMembers(
  members: readonly ResponseMember[],
  segments: readonly { readonly name: string; readonly array: boolean }[],
  position: number,
): NullableContainerResolution {
  const segment = segments[position];
  if (segment === undefined) {return "none";}

  let structured: NullableContainerResolution = "none";
  const member = members.find((candidate) => candidate.name === segment.name);
  if (member !== undefined) {
    if (segment.array) {
      if (
        position < segments.length - 1 &&
        member.type === TYPES.array &&
        member.items?.type === TYPES.object &&
        member.items.members !== undefined
      ) {
        structured = resolveNullableContainerInMembers(member.items.members, segments, position + 1);
      }

    } else if (position === segments.length - 1) {
      structured = member.type === TYPES.object || member.type === TYPES.array ? "one" : "none";
    } else if (member.type === TYPES.object && member.items === undefined) {

      structured = "none";
    }
  }

  let implicit: NullableContainerResolution = "none";
  const remaining = segments.slice(position);
  if (remaining.every((candidate) => !candidate.array)) {
    const target = remaining.map((candidate) => candidate.name).join(MEMBER_SEPARATOR);
    const prefix = memberPrefix(target);
    if (members.some((candidate) => candidate.name.startsWith(prefix))) {
      implicit = "one";
    }
    const aliasConflicts = members.some((candidate) =>
      (candidate.aliases ?? []).some((alias) =>
        alias === target && (candidate.type === TYPES.object || candidate.type === TYPES.array) || alias.startsWith(prefix)
      )
    );
    if (aliasConflicts && (structured === "one" || implicit === "one")) {
      return "ambiguous";
    }
  }
  return mergeNullableContainerResolution(structured, implicit);
}

export function nullableContainerResolves(root: ResponseDescriptor, path: string): boolean {
  if (path === ADDRESS_ROOT || path === ROOT_ITEMS) {return false;}
  if (root.type === TYPES.object && root.members !== undefined) {
    return resolveNullableContainerInMembers(root.members, controlSegments(path), 0) === "one";
  }
  const rootArrayPrefix = ROOT_ITEMS_PREFIX;
  if (
    root.type === TYPES.array &&
    root.items?.type === TYPES.object &&
    root.items.members !== undefined &&
    path.startsWith(rootArrayPrefix)
  ) {
    return resolveNullableContainerInMembers(
      root.items.members,
      controlSegments(path.slice(rootArrayPrefix.length)),
      0,
    ) === "one";
  }
  return false;
}

export function loadNullableContainers(
  context: ContractValidationContext,
  value: unknown,
  root: ResponseDescriptor,
  credentialMaterialWithheld: readonly string[],
): readonly string[] {
  if (!isPlainJsonArray(value, context.limits.maxNullableContainers) || value.length === 0) {fail();}
  const paths: string[] = [];
  let previous: string | undefined;
  for (const raw of value) {
    const path = requireSafeControlPath(context, raw);
    if (
      previous !== undefined && compareUtf8(previous, path) >= 0 ||
      !nullableContainerResolves(root, path) ||
      credentialMaterialWithheld.some((withheld) => {
        const declared = address(LOCATIONS.response, path);
        return withheld === declared ||
          withheld.startsWith(memberPrefix(declared)) || withheld.startsWith(indexPrefix(declared)) ||
          declared.startsWith(memberPrefix(withheld)) || declared.startsWith(indexPrefix(withheld));
      })
    ) {
      fail();
    }
    previous = path;
    paths.push(path);
  }
  return Object.freeze(paths);
}
