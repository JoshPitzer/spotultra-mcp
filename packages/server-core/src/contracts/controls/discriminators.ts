import type { ContractValidationContext } from "../validation/options.js";
import { scalarMatches } from "../schema/scalar.js";
import { requestDescriptorAt, requireSafeControlPath, requiredWrapperResolves } from "./paths.js";
import type { DiscriminatorBranch, DiscriminatorDefinition, DiscriminatorMemberType, DiscriminatorScope, JsonScalar, MemberGroup, RequestBodySection, RequestDescriptor, RequestMember, RequiredWrapper, ResponseDescriptor, ResponseMember, ScalarType } from "../model/types.js";
import { controlsConfig } from "./config.js";
import { ARRAY_SUFFIX, MEMBER_SEPARATOR, arrayContext, arrayItems, memberPath, memberPrefix } from "../../shared/addresses.js";
import { CLOSED_KEYS, KEYS, SCALAR_TYPES, TYPES } from "../schema/vocabulary.js";
import { consumeNode } from "../validation/budget.js";
import type { NodeBudget } from "../validation/budget.js";
import { CHECKS, fail } from "../validation/errors.js";
import { isJsonScalar, isNonblankString, isPlainJsonArray, isPlainJsonObject, readOwnDataValue, requireClosedKeys, requireString } from "../validation/json.js";

const MINIMUM_BRANCHES = controlsConfig.bounds.minimum_branches;

const { ownership: OWNERSHIP, required_wrapper_when: WRAPPER_WHEN, member_group_choose: GROUP_CHOOSE } = controlsConfig.grammar;

function scopesOverlap(left: DiscriminatorScope, right: DiscriminatorScope): boolean {
  return left.path === right.path && left.values.some((value) => right.values.includes(value));
}

function sameMembers(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((member) => right.includes(member));
}

function sameBranches(left: readonly DiscriminatorBranch[], right: readonly DiscriminatorBranch[]): boolean {
  return left.length === right.length && left.every((branch) => right.some((other) => other.value === branch.value && sameMembers(other.members, branch.members) && sameMembers(other.required, branch.required)));
}

function repeatAllowed(earlier: DiscriminatorDefinition, scope: DiscriminatorScope, branches: readonly DiscriminatorBranch[]): boolean {
  if (earlier.scope === undefined || scopesOverlap(earlier.scope, scope)) return false;
  return earlier.scope.path === scope.path || sameBranches(earlier.branches, branches);
}

function contextEncloses(outer: string, inner: string): boolean {
  return outer.length === 0 || outer === inner || inner.startsWith(memberPrefix(outer));
}

function loadScope(context: ContractValidationContext, value: unknown, path: string, earlier: readonly DiscriminatorDefinition[]): DiscriminatorScope {
  if (!isPlainJsonObject(value)) {
    fail();
  }
  requireClosedKeys(value, CLOSED_KEYS.discriminator_scope);
  const enclosingPath = requireSafeControlPath(context, requireString(value, KEYS.path));
  const valuesRaw = readOwnDataValue(value, KEYS.values);
  if (!valuesRaw.present || !isPlainJsonArray(valuesRaw.value) || valuesRaw.value.length === 0 || !valuesRaw.value.every(isJsonScalar)) {
    fail();
  }
  const values = valuesRaw.value as JsonScalar[];
  if (new Set(values.map((entry) => JSON.stringify(entry))).size !== values.length) {
    fail();
  }
  if (enclosingPath === path) {
    fail(CHECKS.discriminator_scope_own_path, path);
  }
  const enclosingDeclarations = earlier.filter((definition) => definition.path === enclosingPath);
  if (enclosingDeclarations.length === 0 || !contextEncloses(arrayContext(enclosingPath), arrayContext(path)) || values.some((entry) => !enclosingDeclarations.some((definition) => definition.branches.some((branch) => branch.value === entry)))) {
    fail(CHECKS.discriminator_scope_unresolved, path);
  }
  return Object.freeze({ path: enclosingPath, values: Object.freeze([...values]) });
}

function loadTypeFormat(value: object): { readonly format?: string } {
  const format = readOwnDataValue(value, KEYS.format);
  if (format.present && !isNonblankString(format.value)) {
    fail();
  }
  return format.present ? { format: format.value as string } : {};
}

function loadBranchItems(context: ContractValidationContext, value: unknown, budget: NodeBudget, depth: number): ResponseDescriptor {
  if (!isPlainJsonObject(value)) {
    fail();
  }
  requireClosedKeys(value, CLOSED_KEYS.member_type_items);
  consumeNode(context, budget, depth);
  const type = requireString(value, KEYS.type);
  const items = readOwnDataValue(value, KEYS.items);
  if (type === TYPES.array ? readOwnDataValue(value, KEYS.format).present : !SCALAR_TYPES.has(type) || items.present) {
    fail();
  }
  return Object.freeze({ type: type as ResponseDescriptor["type"], binaryFormat: false, ...loadTypeFormat(value), ...(type === TYPES.array ? { items: loadBranchItems(context, items.value, budget, depth + 1) } : {}) });
}

function loadMemberType(context: ContractValidationContext, value: object, path: string, response: boolean, budget: NodeBudget): DiscriminatorMemberType {
  const depth = controlsConfig.bounds.depth.discriminator_member_types;
  const type = requireString(value, KEYS.type);
  const items = readOwnDataValue(value, KEYS.items);
  if (response && type === TYPES.array && !readOwnDataValue(value, KEYS.format).present) {
    return Object.freeze({ path, type: TYPES.array as "array", items: loadBranchItems(context, items.value, budget, depth + 1) });
  }
  if (!SCALAR_TYPES.has(type) || items.present) {
    fail();
  }
  return Object.freeze({ path, type: type as ScalarType, ...loadTypeFormat(value) });
}

export function loadDiscriminators(
  context: ContractValidationContext,
  value: unknown,
  response: boolean,
  budget?: NodeBudget,
): readonly DiscriminatorDefinition[] {
  if (!isPlainJsonArray(value, context.limits.maxDiscriminators) || value.length === 0) {
    fail();
  }
  const result: DiscriminatorDefinition[] = [];
  for (const raw of value) {
    if (!isPlainJsonObject(raw)) {
      fail();
    }
    requireClosedKeys(raw, CLOSED_KEYS.discriminator);
    const path = requireSafeControlPath(context, requireString(raw, KEYS.path));
    const ownership = requireString(raw, KEYS.ownership);
    const derivedRaw = readOwnDataValue(raw, KEYS.derived_value);
    if ((ownership !== OWNERSHIP.person_owned && ownership !== OWNERSHIP.derived) || (response && ownership !== OWNERSHIP.derived)) {
      fail();
    }
    if ((ownership === OWNERSHIP.derived && !response) !== derivedRaw.present || (response && derivedRaw.present) || (ownership === OWNERSHIP.person_owned && derivedRaw.present)) {
      fail();
    }
    const scopeRaw = readOwnDataValue(raw, KEYS.scope);
    const scope = scopeRaw.present ? loadScope(context, scopeRaw.value, path, result) : undefined;
    const branchesRaw = readOwnDataValue(raw, KEYS.branches);
    const minimumBranches = ownership === OWNERSHIP.derived && !response ? MINIMUM_BRANCHES.derived_request : MINIMUM_BRANCHES.otherwise;
    if (!branchesRaw.present || !isPlainJsonArray(branchesRaw.value) || branchesRaw.value.length < minimumBranches) {
      fail(CHECKS.discriminator_branches_too_few, path);
    }
    const branches: DiscriminatorBranch[] = [];
    const branchValues = new Set<string>();
    for (const rawBranch of branchesRaw.value) {
      if (!isPlainJsonObject(rawBranch)) {
        fail();
      }
      requireClosedKeys(rawBranch, response ? CLOSED_KEYS.response_branch : CLOSED_KEYS.request_branch);
      const branchValue = readOwnDataValue(rawBranch, KEYS.value);
      if (!branchValue.present || !isJsonScalar(branchValue.value)) {
        fail();
      }
      const valueKey = JSON.stringify(branchValue.value);
      if (branchValues.has(valueKey)) {
        fail();
      }
      branchValues.add(valueKey);
      const membersRaw = readOwnDataValue(rawBranch, KEYS.members);
      const requiredRaw = readOwnDataValue(rawBranch, KEYS.required);
      if (!membersRaw.present || !requiredRaw.present || !isPlainJsonArray(membersRaw.value, context.limits.maxBranchMembers) || !isPlainJsonArray(requiredRaw.value, context.limits.maxBranchMembers)) {
        fail();
      }
      const members = membersRaw.value.map((member) => requireSafeControlPath(context, member));
      const required = requiredRaw.value.map((member) => requireSafeControlPath(context, member));
      if (new Set(members).size !== members.length || new Set(required).size !== required.length || required.some((member) => !members.includes(member))) {
        fail();
      }
      const memberTypesRaw = readOwnDataValue(rawBranch, KEYS.member_types);
      let memberTypes: readonly DiscriminatorMemberType[] | undefined;
      if (memberTypesRaw.present) {
        if (budget === undefined || !isPlainJsonArray(memberTypesRaw.value, context.limits.maxBranchMembers) || memberTypesRaw.value.length === 0) {
          fail();
        }
        const mappings: DiscriminatorMemberType[] = [];
        const mappedPaths = new Set<string>();
        for (const rawMapping of memberTypesRaw.value) {
          if (!isPlainJsonObject(rawMapping)) {
            fail();
          }
          requireClosedKeys(rawMapping, CLOSED_KEYS.member_type);
          consumeNode(context, budget, controlsConfig.bounds.depth.discriminator_member_types);
          const mappingPath = requireSafeControlPath(context, requireString(rawMapping, KEYS.path));
          if (mappedPaths.has(mappingPath) || !members.includes(mappingPath)) {
            fail();
          }
          mappedPaths.add(mappingPath);
          mappings.push(loadMemberType(context, rawMapping, mappingPath, response, budget));
        }
        memberTypes = Object.freeze(mappings);
      }
      branches.push(Object.freeze({
        value: branchValue.value as JsonScalar,
        members: Object.freeze(members),
        required: Object.freeze(required),
        ...(memberTypes === undefined ? {} : { memberTypes }),
      }));
    }
    if (derivedRaw.present && !branchValues.has(JSON.stringify(derivedRaw.value))) {
      fail();
    }
    const earlierDeclarations = result.filter((earlier) => earlier.path === path);
    if (earlierDeclarations.length && (!response || scope === undefined || !earlierDeclarations.every((earlier) => repeatAllowed(earlier, scope, branches)))) {
      fail(CHECKS.discriminator_path_repeated, path);
    }
    result.push(Object.freeze({
      path,
      ownership: ownership as "person_owned" | "derived",
      ...(derivedRaw.present ? { derivedValue: derivedRaw.value as JsonScalar } : {}),
      ...(scope === undefined ? {} : { scope }),
      branches: Object.freeze(branches),
    }));
  }
  return Object.freeze(result);
}

export function loadRequiredWrappers(context: ContractValidationContext, value: unknown): readonly RequiredWrapper[] {
  if (!isPlainJsonArray(value, context.limits.maxRequiredWrappers) || value.length === 0) {
    fail();
  }
  const result: RequiredWrapper[] = [];
  const seen = new Set<string>();
  for (const raw of value) {
    if (!isPlainJsonObject(raw)) {
      fail();
    }
    requireClosedKeys(raw, CLOSED_KEYS.required_wrapper);
    const path = requireSafeControlPath(context, requireString(raw, KEYS.path));
    const when = requireString(raw, KEYS.when);
    if ((when !== WRAPPER_WHEN.always && when !== WRAPPER_WHEN.parent_present) || seen.has(path)) {
      fail();
    }
    seen.add(path);
    result.push(Object.freeze({ path, when: when as RequiredWrapper["when"] }));
  }
  return Object.freeze(result);
}

export function loadMemberGroups(context: ContractValidationContext, value: unknown): readonly MemberGroup[] {
  if (!isPlainJsonArray(value, context.limits.maxMemberGroups) || value.length === 0) {
    fail(CHECKS.member_groups_malformed, KEYS.member_groups);
  }
  const result: MemberGroup[] = [];
  for (const raw of value) {
    if (!isPlainJsonObject(raw)) {
      fail(CHECKS.member_groups_malformed, KEYS.member_groups);
    }
    const unknown = Object.keys(raw).find((key) => !CLOSED_KEYS.member_group.has(key));
    if (unknown !== undefined) {
      fail(CHECKS.member_group_key_unknown, unknown);
    }
    const membersRaw = readOwnDataValue(raw, KEYS.members);
    if (!membersRaw.present || !isPlainJsonArray(membersRaw.value, context.limits.maxBranchMembers) || membersRaw.value.length < controlsConfig.bounds.minimum_group_members) {
      fail(CHECKS.member_group_members_too_few, KEYS.members);
    }
    const members = membersRaw.value.map((member) => requireSafeControlPath(context, member));
    const choose = readOwnDataValue(raw, KEYS.choose);
    if (!choose.present || typeof choose.value !== "string" || !Object.values(GROUP_CHOOSE).includes(choose.value)) {
      fail(CHECKS.member_group_choose_unknown, members[0]);
    }
    const repeated = members.find((member, at) => members.indexOf(member) !== at);
    if (repeated !== undefined) {
      fail(CHECKS.member_group_member_repeated, repeated);
    }
    result.push(Object.freeze({ members: Object.freeze(members), choose: choose.value as MemberGroup["choose"] }));
  }
  return Object.freeze(result);
}

interface TypedShape {
  readonly type: string;
  readonly items?: TypedShape;
  readonly members?: readonly (TypedShape & { readonly name: string })[];
}

function typedByBranch(descriptor: TypedShape | null): boolean {
  return descriptor?.type === TYPES.discriminated_scalar || descriptor?.type === TYPES.array && descriptor.items?.type === TYPES.discriminated_items;
}

function fitsPlaceholder(descriptor: TypedShape | null, mapping: DiscriminatorMemberType): boolean {
  return typedByBranch(descriptor) && (descriptor?.type === TYPES.array) === (mapping.type === TYPES.array);
}

export function discriminatedPaths(root: TypedShape): readonly string[] {
  const paths: string[] = [];
  const walkDescriptor = (prefix: string, descriptor: TypedShape): void => {
    if (descriptor.type === TYPES.array && descriptor.items !== undefined) {
      walkDescriptor(arrayItems(prefix), descriptor.items);
      return;
    }
    if (descriptor.type === TYPES.object && descriptor.members !== undefined) {
      for (const member of descriptor.members) {
        const path = prefix.length === 0 ? member.name : memberPath(prefix, member.name);
        if (typedByBranch(member)) {
          paths.push(path);
        } else if (member.type === TYPES.array && member.items !== undefined) {
          walkDescriptor(arrayItems(path), member.items);
        }
      }
    }
  };
  walkDescriptor("", root);
  return Object.freeze(paths);
}

function parentControlPath(path: string): string {
  const separator = path.lastIndexOf(MEMBER_SEPARATOR);
  return separator < 0 ? "" : path.slice(0, separator);
}

export function validateDiscriminatedMembers(
  placeholders: readonly string[],
  definitions: readonly DiscriminatorDefinition[],
  descriptorAt: (path: string) => TypedShape | null,
): void {
  const placeholderSet = new Set(placeholders);

  for (const definition of definitions) {
    for (const branch of definition.branches) {
      for (const mapping of branch.memberTypes ?? []) {
        const descriptor = descriptorAt(mapping.path);
        if (
          !fitsPlaceholder(descriptor, mapping) ||
          parentControlPath(mapping.path) !== parentControlPath(definition.path)
        ) {
          fail();
        }
      }
    }
  }

  for (const placeholder of placeholders) {
    const owners = definitions.filter((definition) =>
      definition.branches.some((branch) => branch.members.includes(placeholder)),
    );
    if (owners.length !== 1) {
      fail();
    }
    const owner = owners[0] as DiscriminatorDefinition;
    const concreteTypes = new Set<string>();
    for (const branch of owner.branches) {
      const mappings = (branch.memberTypes ?? []).filter((mapping) => mapping.path === placeholder);
      if (branch.members.includes(placeholder)) {
        if (mappings.length !== 1) {
          fail();
        }
        const { type, items } = mappings[0] as DiscriminatorMemberType;
        concreteTypes.add(items === undefined ? type : JSON.stringify(items));
      } else if (mappings.length !== 0) {
        fail();
      }
    }
    if (concreteTypes.size < controlsConfig.bounds.minimum_discriminated_types) {
      fail();
    }
  }

  for (const definition of definitions) {
    for (const branch of definition.branches) {
      for (const member of branch.members) {
        if (typedByBranch(descriptorAt(member)) && !placeholderSet.has(member)) {
          fail();
        }
      }
    }
  }
}

export function validateDiscriminatorDescriptors(
  definitions: readonly DiscriminatorDefinition[],
  descriptorAt: (path: string) => RequestDescriptor | RequestMember | ResponseDescriptor | ResponseMember | null,
): void {
  for (const definition of definitions) {
    const discriminator = descriptorAt(definition.path);
    if (discriminator === null || !SCALAR_TYPES.has(discriminator.type)) {fail();}
    for (const branch of definition.branches) {
      if (!scalarMatches(discriminator.type, branch.value)) {fail();}
      for (const member of branch.members) {
        if (descriptorAt(member) === null) {fail();}
      }
    }
  }
}

export function validateSchema3RequestControls(
  body: RequestBodySection | null,
  discriminators: readonly DiscriminatorDefinition[],
  wrappers: readonly RequiredWrapper[],
  groups: readonly MemberGroup[],
): void {
  if ((discriminators.length > 0 || wrappers.length > 0 || groups.length > 0) && (body === null || body.root.type !== TYPES.object || body.members === undefined)) {fail();}
  if (body?.members === undefined) {return;}
  const members = body.members as readonly RequestMember[];
  validateDiscriminatorDescriptors(discriminators, (path) => requestDescriptorAt(members, path));
  validateDiscriminatedMembers(discriminatedPaths({ type: body.root.type, members }), discriminators, (path) => requestDescriptorAt(members, path));
  for (const wrapper of wrappers) {
    if (!requiredWrapperResolves(body.members, wrapper.path)) {fail(CHECKS.required_wrapper_unresolved, wrapper.path);}
  }
  for (const group of groups) {
    const parent = parentControlPath(group.members[0] as string);
    const unresolved = group.members.find((member) => parentControlPath(member) !== parent || member.endsWith(ARRAY_SUFFIX) || !requiredWrapperResolves(members, member));
    if (unresolved !== undefined) {fail(CHECKS.member_group_unresolved, unresolved);}
    const required = group.members.find((member) => {
      const descriptor = requestDescriptorAt(members, member);
      return (descriptor !== null && "required" in descriptor && descriptor.required === true) || wrappers.some((wrapper) => wrapper.path === member);
    });
    if (required !== undefined) {fail(CHECKS.member_group_member_required, required);}
  }
}
