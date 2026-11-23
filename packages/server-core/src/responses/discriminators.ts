import type { DiscriminatorDefinition, JsonScalar, ResponseDescriptor, ResponseMember, ScalarType } from "../contracts/index.js";
import type { ProjectionContext, ProjectionLimits } from "./types.js";
import { isScalarLeaf } from "../contracts/index.js";
import { ContractViolation } from "./primitives.js";
import { contextRead, discriminatorApplies, isPlainJsonArray, isPlainJsonObject, membersOutsideScope, readOwnDataValue, readResponseMemberValue, type ScopeLookup } from "../contracts/index.js";
import { ARRAY_SUFFIX, MEMBER_SEPARATOR, RESPONSE_PREFIX } from "../shared/addresses.js";
import { shared } from "../shared/config.js";
import { LEADING_MEMBER_SEPARATOR } from "./address.js";
import { readCandidateWithNullableContainer } from "./members.js";

const memberTypes = shared.contract.member_types;

export type DiscriminatorContext = { readonly container: object; readonly elements: ReadonlyMap<string, object> } & (
  | { readonly state: "active"; readonly value: unknown }
  | { readonly state: "inactive_optional" }
  | { readonly state: "inactive_nullable" }
);

export function memberLeafContainer(container: object, memberName: string): object {
  if (readOwnDataValue(container, memberName).present || !memberName.includes(MEMBER_SEPARATOR)) {
    return container;
  }
  let current: unknown = container;
  const segments = memberName.split(MEMBER_SEPARATOR);
  for (let index = 0; index < segments.length - 1; index += 1) {
    if (!isPlainJsonObject(current)) {
      throw new ContractViolation();
    }
    const step = readOwnDataValue(current, segments[index] as string);
    if (!step.present) {
      throw new ContractViolation();
    }
    current = step.value;
  }
  if (!isPlainJsonObject(current)) {
    throw new ContractViolation();
  }
  return current;
}

export function discriminatedScalarType(
  container: object,
  member: ResponseMember,
  ctx: ProjectionContext,
): ScalarType | undefined {
  const leafContainer = memberLeafContainer(container, member.name);
  const memberName = member.name.slice(member.name.lastIndexOf(MEMBER_SEPARATOR) + 1);
  return ctx.discriminatedScalars.get(leafContainer)?.get(memberName);
}

export function discriminatorDescriptor(root: ResponseDescriptor, path: string): ResponseMember | null {
  let members = root.type === memberTypes.object ? root.members : undefined;
  let remaining = path;
  while (members !== undefined) {
    const arrayBoundary = remaining.indexOf(ARRAY_SUFFIX);
    if (arrayBoundary < 0) {
      return members.find((member) => member.name === remaining) ?? null;
    }
    const memberName = remaining.slice(0, arrayBoundary);
    const member = members.find((candidate) => candidate.name === memberName);
    if (member?.type !== memberTypes.array || member.items?.type !== memberTypes.object) {
      return null;
    }
    members = member.items.members;
    remaining = remaining.slice(arrayBoundary + ARRAY_SUFFIX.length).replace(LEADING_MEMBER_SEPARATOR, "");
  }
  return null;
}

export function discriminatorContexts(
  rawResponse: unknown,
  path: string,
  descriptor: ResponseMember,
  nullableContainers: ReadonlySet<string>,
  limits: ProjectionLimits,
): readonly DiscriminatorContext[] {
  const arraySegments = path.split(ARRAY_SUFFIX);
  let values: { readonly value: unknown; readonly elements: ReadonlyMap<string, object> }[] = [{ value: rawResponse, elements: new Map() }];
  let traversalPrefix = "";
  for (let index = 0; index < arraySegments.length - 1; index += 1) {
    const name = (arraySegments[index] as string).replace(LEADING_MEMBER_SEPARATOR, "");
    const memberPath = traversalPrefix.length === 0 ? name : `${traversalPrefix}${MEMBER_SEPARATOR}${name}`;
    const context = `${memberPath}${ARRAY_SUFFIX}`;
    const next: typeof values = [];
    for (const { value, elements } of values) {
      if (!isPlainJsonObject(value)) {throw new ContractViolation();}
      const found = readCandidateWithNullableContainer(
        value,
        name,
        name,
        `${RESPONSE_PREFIX}${memberPath}`,
        nullableContainers,
      );
      if (found.kind === "container_mismatch") {throw new ContractViolation();}
      if (found.kind === "absent" || found.kind === "inactive_nullable") {continue;}
      if (!isPlainJsonArray(found.value, limits.workUnits)) {throw new ContractViolation();}
      for (const entry of found.value) {
        if (!isPlainJsonObject(entry)) {throw new ContractViolation();}
        next.push({ value: entry, elements: new Map(elements).set(context, entry) });
      }
    }
    values = next;
    traversalPrefix = context;
  }
  const leaf = (arraySegments.at(-1) as string).replace(LEADING_MEMBER_SEPARATOR, "");
  if (leaf.length === 0) {throw new ContractViolation();}
  const leafPath = traversalPrefix.length === 0 ? leaf : `${traversalPrefix}${MEMBER_SEPARATOR}${leaf}`;
  return values.map(({ value, elements }) => {
    if (!isPlainJsonObject(value)) {throw new ContractViolation();}
    const found = readCandidateWithNullableContainer(
      value,
      leaf,
      leaf,
      `${RESPONSE_PREFIX}${leafPath}`,
      nullableContainers,
    );
    if (found.kind === "container_mismatch") {throw new ContractViolation();}
    if (found.kind === "inactive_nullable") {
      return { state: "inactive_nullable" as const, container: value, elements };
    }
    if (found.kind === "absent" || found.value === null) {
      if (descriptor.alwaysPresent !== false) {throw new ContractViolation();}
      return { state: "inactive_optional" as const, container: value, elements };
    }
    return { state: "active" as const, container: value, elements, value: found.value };
  });
}

function responseLookup(container: unknown, path: string): ScopeLookup {
  const found = readResponseMemberValue(container, path);
  return found.kind === "present" ? { present: true, value: found.value } : { present: false, value: undefined };
}

export function branchMemberValue(rawResponse: unknown, context: DiscriminatorContext, discriminatorPath: string, memberPath: string): ReturnType<typeof readResponseMemberValue> {
  const arrayBoundary = discriminatorPath.lastIndexOf(ARRAY_SUFFIX);
  const contextPrefix = arrayBoundary < 0 ? "" : discriminatorPath.slice(0, arrayBoundary + ARRAY_SUFFIX.length);
  if (contextPrefix.length > 0 && memberPath.startsWith(`${contextPrefix}${MEMBER_SEPARATOR}`)) {
    return readResponseMemberValue(context.container, memberPath.slice(contextPrefix.length + MEMBER_SEPARATOR.length));
  }
  return readResponseMemberValue(rawResponse, memberPath);
}

export function discriminatorValueMatches(descriptor: ResponseMember, value: unknown): boolean {
  return descriptor.type === memberTypes.string ? typeof value === "string"
    : descriptor.type === memberTypes.integer ? typeof value === "number" && Number.isSafeInteger(value)
    : descriptor.type === memberTypes.number ? typeof value === "number" && Number.isFinite(value)
    : descriptor.type === memberTypes.boolean && typeof value === "boolean";
}

export function validateResponseDiscriminators(
  rawResponse: unknown,
  root: ResponseDescriptor,
  definitions: readonly DiscriminatorDefinition[],
  enums: ReadonlyMap<number, { readonly values: readonly JsonScalar[]; readonly closed: boolean }>,
  nullableContainers: ReadonlySet<string>,
  limits: ProjectionLimits,
): WeakMap<object, ReadonlyMap<string, ScalarType>> {
  const mutableAssociations = new WeakMap<object, Map<string, ScalarType>>();
  for (const definition of definitions) {
    const descriptor = discriminatorDescriptor(root, definition.path);
    if (descriptor === null || !isScalarLeaf(descriptor)) {
      throw new ContractViolation();
    }
    const branchMembers = new Set(definition.branches.flatMap((branch) => branch.members));
    for (const context of discriminatorContexts(rawResponse, definition.path, descriptor, nullableContainers, limits)) {
      if (context.state === "inactive_nullable") {
        continue;
      }
      const scoped = contextRead(rawResponse, context.elements, responseLookup);
      if (!discriminatorApplies(definitions, definition, scoped)) {
        for (const member of membersOutsideScope(definitions, definition, scoped)) {
          if (branchMemberValue(rawResponse, context, definition.path, member).kind !== "absent") {
            throw new ContractViolation();
          }
        }
        continue;
      }
      if (context.state === "inactive_optional") {
        for (const member of branchMembers) {
          if (branchMemberValue(rawResponse, context, definition.path, member).kind !== "absent") {
            throw new ContractViolation();
          }
        }
        continue;
      }
      if (!discriminatorValueMatches(descriptor, context.value)) {
        throw new ContractViolation();
      }
      const branch = definition.branches.find((candidate) => candidate.value === context.value);
      if (branch === undefined) {
        const enumDocument = descriptor.enum_ref === undefined ? undefined : enums.get(descriptor.enum_ref);
        if (enumDocument === undefined || (enumDocument.closed !== false && !enumDocument.values.some((value) => value === context.value))) {throw new ContractViolation();}
        for (const member of branchMembers) {
          if (branchMemberValue(rawResponse, context, definition.path, member).kind !== "absent") {
            throw new ContractViolation();
          }
        }
        continue;
      }
      for (const required of branch.required) {
        if (branchMemberValue(rawResponse, context, definition.path, required).kind !== "present") {
          throw new ContractViolation();
        }
      }
      const active = new Set(branch.members);
      for (const candidate of definition.branches) {
        if (candidate === branch) {continue;}
        for (const member of candidate.members) {
          if (!active.has(member) && branchMemberValue(rawResponse, context, definition.path, member).kind === "present") {
            throw new ContractViolation();
          }
        }
      }
      for (const mapping of branch.memberTypes ?? []) {
        const separator = mapping.path.lastIndexOf(MEMBER_SEPARATOR);
        const memberName = separator < 0 ? mapping.path : mapping.path.slice(separator + MEMBER_SEPARATOR.length);
        let associations = mutableAssociations.get(context.container);
        if (associations === undefined) {
          associations = new Map<string, ScalarType>();
          mutableAssociations.set(context.container, associations);
        }
        if (associations.has(memberName)) {
          throw new ContractViolation();
        }
        associations.set(memberName, mapping.type);
      }
    }
  }
  return mutableAssociations;
}
