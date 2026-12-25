import type { ResponseDescriptor, ResponseMember, ResponseVariant } from "../model/types.js";
import { LOCATIONS, RESPONSE_ROOT, RESPONSE_ROOT_ITEMS, address, arrayItems, memberPath } from "../../shared/addresses.js";
import { SCALAR_TYPES, TYPES } from "../schema/vocabulary.js";
import { responseConfig } from "./config.js";
import { fail } from "../validation/errors.js";

const ALWAYS = responseConfig.grammar.sensitivity.when.always;

export function isScalarLeaf(descriptor: ResponseDescriptor | ResponseMember): boolean {
  return SCALAR_TYPES.has(descriptor.type) && !descriptor.binaryFormat;
}

export function isBinaryRoot(root: ResponseDescriptor | null | undefined): boolean {
  return root?.type === TYPES.binary || root?.binaryFormat === true;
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
    const credentialAlways = inheritedAlways || descriptor.sensitivity?.when === ALWAYS;
    if (!inheritedAlways && credentialAlways) {
      withhold(prefix);
    }
    if (credentialAlways) {
      return;
    }

    if (descriptor.type === TYPES.dynamic_scalar_record || descriptor.type === TYPES.discriminated_items) {
      addPath(prefix);
      return;
    }
    if (descriptor.type === TYPES.array && descriptor.items) {
      walkDescriptorAsArrayItem(arrayItems(prefix), descriptor.items);
      return;
    }
    if (isScalarLeaf(descriptor)) {
      addPath(prefix);
      return;
    }
    if (descriptor.type === TYPES.object && descriptor.members) {
      for (const member of descriptor.members) {
        walkMember(memberPath(prefix, member.name), member);
      }
    }
  };

  function walkMember(prefix: string, member: ResponseMember, inheritedAlways = false): void {
    const credentialAlways = inheritedAlways || member.sensitivity?.when === ALWAYS;
    if (!inheritedAlways && credentialAlways) {
      withhold(prefix);
    }
    if (credentialAlways) {
      return;
    }
    if (member.type === TYPES.array && member.items) {
      walkDescriptorAsArrayItem(arrayItems(prefix), member.items);
      return;
    }
    if (member.type === TYPES.object && member.members !== undefined) {
      for (const nested of member.members) walkMember(memberPath(prefix, nested.name), nested);
      return;
    }
    if (member.type === TYPES.discriminated_scalar || isScalarLeaf(member)) {
      addPath(prefix);
    }
  }

  const rootCredential = root.sensitivity?.when === ALWAYS;
  if (rootCredential) {
    withhold(RESPONSE_ROOT);
  } else {
    if (root.type === TYPES.array && root.items) {
      walkDescriptorAsArrayItem(RESPONSE_ROOT_ITEMS, root.items);
    } else if (isScalarLeaf(root)) {
      addPath(RESPONSE_ROOT);
    } else if (root.type === TYPES.object && root.members) {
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

export function compileResponseVariantPaths(responseVariants: readonly ResponseVariant[]): {
  readonly selectablePaths: readonly string[];
  readonly credentialMaterialWithheld: readonly string[];
} {
  const union: string[] = [];
  const seen = new Set<string>();
  const withheldUnion: string[] = [];
  const withheldSeen = new Set<string>();
  for (const variant of responseVariants) {
    for (const selectable of variant.selectablePaths) {
      if (!seen.has(selectable)) {
        seen.add(selectable);
        union.push(selectable);
      }
    }
    for (const withheld of variant.credentialMaterialWithheld ?? []) {
      if (!withheldSeen.has(withheld)) {
        withheldSeen.add(withheld);
        withheldUnion.push(withheld);
      }
    }
  }
  const selectablePaths: readonly string[] = Object.freeze(union);
  const credentialMaterialWithheld: readonly string[] = Object.freeze(withheldUnion.sort((left, right) => left.localeCompare(right)));
  return { selectablePaths, credentialMaterialWithheld };
}
