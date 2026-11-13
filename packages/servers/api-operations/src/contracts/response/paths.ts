import type { ResponseDescriptor, ResponseMember } from "../model/types.js";
import { LOCATIONS, RESPONSE_ROOT, RESPONSE_ROOT_ITEMS, address, arrayItems, memberPath } from "../../shared/addresses.js";
import { SCALAR_TYPES } from "../schema/vocabulary.js";
import { fail } from "../validation/errors.js";

export function isScalarLeaf(descriptor: ResponseDescriptor | ResponseMember): boolean {
  return SCALAR_TYPES.has(descriptor.type) && !descriptor.binaryFormat;
}

export function isBinaryRoot(root: ResponseDescriptor | null | undefined): boolean {
  return root?.type === "binary" || root?.binaryFormat === true;
}

export function compileResponsePaths(root: ResponseDescriptor): {
  readonly selectable: readonly string[];
  readonly withheld: readonly string[];
} {
  const paths: string[] = [];
  const seen = new Set<string>();
  const withheld: string[] = [];
  const withheldSeen = new Set<string>();

  const addPath = (path: string): void => {
    if (seen.has(path)) {
      fail();
    }
    seen.add(path);
    paths.push(path);
  };

  const withhold = (path: string): void => {
    if (!withheldSeen.has(path)) {
      withheldSeen.add(path);
      withheld.push(path);
    }
  };

  const walkDescriptorAsArrayItem = (prefix: string, descriptor: ResponseDescriptor, inheritedAlways = false): void => {
    const credentialAlways = inheritedAlways || descriptor.sensitivity?.when === "always";
    if (!inheritedAlways && credentialAlways) {
      withhold(prefix);
    }
    if (credentialAlways) {
      return;
    }

    if (descriptor.type === "dynamic_scalar_record") {
      addPath(prefix);
      return;
    }
    if (descriptor.type === "array" && descriptor.items) {
      walkDescriptorAsArrayItem(arrayItems(prefix), descriptor.items);
      return;
    }
    if (isScalarLeaf(descriptor)) {
      addPath(prefix);
      return;
    }
    if (descriptor.type === "object" && descriptor.members) {
      for (const member of descriptor.members) {
        walkMember(memberPath(prefix, member.name), member);
      }
    }
  };

  function walkMember(prefix: string, member: ResponseMember, inheritedAlways = false): void {
    const credentialAlways = inheritedAlways || member.sensitivity?.when === "always";
    if (!inheritedAlways && credentialAlways) {
      withhold(prefix);
    }
    if (credentialAlways) {
      return;
    }
    if (member.type === "array" && member.items) {
      walkDescriptorAsArrayItem(arrayItems(prefix), member.items);
      return;
    }
    if (member.type === "object" && member.members !== undefined) {
      for (const nested of member.members) walkMember(memberPath(prefix, nested.name), nested);
      return;
    }
    if (member.type === "discriminated_scalar" || isScalarLeaf(member)) {
      addPath(prefix);
    }
  }

  const rootCredential = root.sensitivity?.when === "always";
  if (rootCredential) {
    withhold(RESPONSE_ROOT);
  } else {
    if (root.type === "array" && root.items) {
      walkDescriptorAsArrayItem(RESPONSE_ROOT_ITEMS, root.items);
    } else if (isScalarLeaf(root)) {
      addPath(RESPONSE_ROOT);
    } else if (root.type === "object" && root.members) {
      for (const member of root.members) {
        walkMember(address(LOCATIONS.response, member.name), member);
      }
    }
  }

  return Object.freeze({
    selectable: Object.freeze(paths),
    withheld: Object.freeze(withheld.sort((left, right) => left.localeCompare(right))),
  });
}
