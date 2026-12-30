import type { ResponseDescriptor, ResponseMember, ResponseVariant } from "../model/types.js";
import { LOCATIONS, RESPONSE_ROOT, RESPONSE_ROOT_ITEMS, address, arrayItems, memberPath } from "../../shared/addresses.js";
import { SCALAR_TYPES, TYPES } from "../schema/vocabulary.js";
import { responseConfig } from "./config.js";

const ALWAYS = responseConfig.grammar.sensitivity.when.always;

export function isScalarLeaf(descriptor: ResponseDescriptor | ResponseMember): boolean {
  return SCALAR_TYPES.has(descriptor.type) && !descriptor.binaryFormat;
}

export function isOpenObject(descriptor: ResponseDescriptor | ResponseMember): boolean {
  return descriptor.type === TYPES.object && descriptor.members === undefined && descriptor.sensitivity === undefined && !("recursive" in descriptor);
}

export function isBinaryRoot(root: ResponseDescriptor | null | undefined): boolean {
  return root?.type === TYPES.binary || root?.binaryFormat === true;
}

export function holdsBytes(root: ResponseDescriptor): boolean {
  return root.type === TYPES.binary || root.type === TYPES.string && root.binaryFormat;
}

export function compileResponsePaths(root: ResponseDescriptor): {
  readonly selectable: readonly string[];
  readonly withheld: readonly string[];
} {
  const paths: string[] = [];
  const withheld: string[] = [];

  const addPath = (path: string): void => {
    paths.push(path);
  };

  const withhold = (path: string): void => {
    withheld.push(path);
  };

  const walkDescriptorAsArrayItem = (prefix: string, descriptor: ResponseDescriptor): void => {
    const credentialAlways = descriptor.sensitivity?.when === ALWAYS;
    if (credentialAlways) {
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
    if (isScalarLeaf(descriptor) || isOpenObject(descriptor)) {
      addPath(prefix);
      return;
    }
    if (descriptor.type === TYPES.object && descriptor.members) {
      for (const member of descriptor.members) {
        walkMember(memberPath(prefix, member.name), member);
      }
    }
  };

  function walkMember(prefix: string, member: ResponseMember): void {
    const credentialAlways = member.sensitivity?.when === ALWAYS;
    if (credentialAlways) {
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
    if (member.type === TYPES.discriminated_scalar || isScalarLeaf(member) || isOpenObject(member)) {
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
} {
  const union: string[] = [];
  const seen = new Set<string>();
  for (const variant of responseVariants) {
    for (const selectable of variant.selectablePaths) {
      if (!seen.has(selectable)) {
        seen.add(selectable);
        union.push(selectable);
      }
    }
  }
  const selectablePaths: readonly string[] = Object.freeze(union);
  return { selectablePaths };
}
