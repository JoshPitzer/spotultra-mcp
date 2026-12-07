import { isPlainJsonObject, type MemberDeprecation } from "../contracts/index.js";
import type { JsonObject } from "../shared/json.js";
import { arrayItems, memberPath } from "../shared/addresses.js";
import { dotted } from "./json.js";
import type { RequestSlot, ResolvedDescriptor } from "./types.js";

export interface DeprecatedInput extends MemberDeprecation {
  readonly input: string;
}

export function deprecationView(deprecated: MemberDeprecation): JsonObject {
  return { reason: deprecated.reason, ...(deprecated.replacements === undefined ? {} : { replacements: deprecated.replacements.map((entry) => ({ ...entry })) }) };
}

export function deprecatedInputs(slots: readonly RequestSlot[], values: Readonly<Record<string, unknown>>): readonly DeprecatedInput[] {
  const found = new Map<string, DeprecatedInput>();
  const visit = (path: string, descriptor: ResolvedDescriptor, value: unknown): void => {
    if (descriptor.deprecated !== undefined && !found.has(path)) found.set(path, { input: path, ...descriptor.deprecated });
    if (descriptor.items !== undefined && Array.isArray(value)) for (const item of value) visit(arrayItems(path), descriptor.items, item);
    if (descriptor.members === undefined || !isPlainJsonObject(value)) return;
    for (const member of descriptor.members) {
      const lookup = dotted(value, member.name);
      if (lookup.present) visit(memberPath(path, member.name), member, lookup.value);
    }
  };
  for (const slot of slots) if (Object.hasOwn(values, slot.key)) visit(slot.key, slot.descriptor, values[slot.key]);
  return Object.freeze([...found.values()]);
}
