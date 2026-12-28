import { contractsConfig } from "../contracts/config.js";
import { contextRead, discriminatorApplies, isPlainJsonObject, membersOutsideScope, type DiscriminatorBranch, type DiscriminatorDefinition, type LoadedOperationContract, readOwnDataValue, requestDescriptorAt, type ScopeRead } from "../contracts/index.js";
import { ARRAY_SUFFIX, LOCATIONS, MEMBER_SEPARATOR, address, arrayPart, memberPath } from "../shared/addresses.js";
import { shared } from "../shared/config.js";
import { requestsConfig } from "./config.js";
import { dotted, place } from "./json.js";
import { bodyViolation, fixedViolation, unknownMember, violationOf } from "./refusal.js";
import { safeInput } from "./slots.js";
import type { ComposeRequestInput, RequestEnum, CollectedViolation } from "./types.js";
import { formatHolds } from "./validation.js";

const { codes, bounds } = requestsConfig.violations;
const { ownership, required_wrapper_when: wrapperWhen, member_group_choose: groupChoose } = contractsConfig.grammar;
const memberTypes = shared.contract.member_types;

interface Context {
  readonly container: Record<string, unknown>;
  readonly elements: ReadonlyMap<string, unknown>;
}

function contexts(body: unknown, path: string): readonly Context[] {
  let level: { readonly value: unknown; readonly elements: ReadonlyMap<string, unknown> }[] = [{ value: body, elements: new Map() }];
  let reached: string | undefined;
  for (const part of path.split(MEMBER_SEPARATOR).slice(0, -1)) {
    const { array, name } = arrayPart(part);
    const at: string = reached === undefined ? part : memberPath(reached, part);
    reached = at;
    const next: typeof level = [];
    for (const entry of level) {
      const found = dotted(entry.value, name);
      if (!found.present) continue;
      if (array && Array.isArray(found.value)) {
        for (const element of found.value) next.push({ value: element, elements: new Map(entry.elements).set(at, element) });
      } else if (!array) next.push({ value: found.value, elements: entry.elements });
    }
    level = next;
  }
  return level.flatMap((entry) => isPlainJsonObject(entry.value) ? [{ container: entry.value, elements: entry.elements }] : []);
}

function containers(body: unknown, path: string): readonly Record<string, unknown>[] {
  return contexts(body, path).map((entry) => entry.container);
}

function slotRead(values: Readonly<Record<string, unknown>>): ScopeRead {
  return (path) => {
    const exact = readOwnDataValue(values, address(LOCATIONS.body, path));
    if (exact.present) return exact;
    for (let end = path.lastIndexOf(MEMBER_SEPARATOR); end > 0; end = path.lastIndexOf(MEMBER_SEPARATOR, end - 1)) {
      const slot = readOwnDataValue(values, address(LOCATIONS.body, path.slice(0, end)));
      if (slot.present) return dotted(slot.value, path.slice(end + MEMBER_SEPARATOR.length));
    }
    return exact;
  };
}

function outsideScope(contract: LoadedOperationContract, definition: DiscriminatorDefinition, scoped: ScopeRead, read: ScopeRead, violations: CollectedViolation[]): void {
  for (const member of membersOutsideScope(contract.requestDiscriminators ?? [], definition, scoped)) {
    if (read(member).present) violations.push(unknownMember(address(LOCATIONS.body, member), member, []));
  }
}

function selectorEnum(contract: LoadedOperationContract, enums: ReadonlyMap<number, RequestEnum>, definition: DiscriminatorDefinition): RequestEnum | undefined {
  const enumRef = requestDescriptorAt(contract.body?.members ?? [], definition.path)?.enum_ref;
  return enumRef === undefined ? undefined : enums.get(enumRef);
}

function offered(contract: LoadedOperationContract, members: readonly string[]): readonly string[] {
  return members.filter((member) => {
    const descriptor = requestDescriptorAt(contract.body?.members ?? [], member);
    return descriptor === null || safeInput(descriptor);
  });
}

function unlistedPermitted(document: RequestEnum | undefined, selected: unknown): boolean {
  return document !== undefined && (document.closed === false || document.values.some((value) => value === selected));
}

const NO_MEMBERS: Pick<DiscriminatorBranch, "members" | "required" | "memberTypes"> = Object.freeze({ members: Object.freeze([]), required: Object.freeze([]) });

function branchValues(contract: LoadedOperationContract, enums: ReadonlyMap<number, RequestEnum>, definition: DiscriminatorDefinition, selected: unknown, read: (path: string) => { present: boolean; value: unknown }, named: (path: string) => string, violations: CollectedViolation[], standIns?: ComposeRequestInput["stand_ins"]): void {
  const key = address(LOCATIONS.body, definition.path);
  const listed = definition.branches.find((entry) => entry.value === selected);
  const document = selectorEnum(contract, enums, definition);
  if (!listed && !unlistedPermitted(document, selected)) {
    violations.push({ key, path: definition.path, code: codes.value_not_permitted, expected: [...new Set([...document?.choices.values ?? [], ...definition.branches.map((entry) => entry.value)])] });
    return;
  }
  const branch = listed ?? NO_MEMBERS;
  for (const member of branch.required) if (!read(member).present) violations.push(bodyViolation(contract, address(LOCATIONS.body, member), member, codes.missing_required));
  const active = new Set(branch.members);
  const taken = offered(contract, branch.members).map(named);
  for (const other of definition.branches) {
    if (other === branch) continue;
    for (const member of other.members) if (!active.has(member) && read(member).present) violations.push(unknownMember(address(LOCATIONS.body, member), member, taken));
  }
  for (const member of branch.memberTypes ?? []) {
    const found = read(member.path);
    if (!found.present) continue;
    const matches = member.type === memberTypes.integer ? typeof found.value === "number" && Number.isSafeInteger(found.value) : member.type === memberTypes.number ? typeof found.value === "number" && Number.isFinite(found.value) : typeof found.value === member.type;
    const described = { ...requestDescriptorAt(contract.body?.members ?? [], member.path), type: member.type, ...(member.format === undefined ? {} : { format: member.format }) };
    if (!matches) violations.push(violationOf(described, address(LOCATIONS.body, member.path), member.path, codes.wrong_type));
    else if (member.format !== undefined) {
      const standIn = typeof found.value === "string" ? standIns?.get(found.value) : undefined;
      const valid = formatHolds(found.value, member.format, standIn);
      if (!valid) violations.push(violationOf(described, address(LOCATIONS.body, member.path), member.path, valid === undefined ? codes.spooled_unavailable : codes.constraint_violated, bounds.format));
    }
  }
}

function parentPresent(path: string, values: Readonly<Record<string, unknown>>): boolean {
  const end = path.lastIndexOf(MEMBER_SEPARATOR);
  if (end < 0) return true;
  const prefix = address(LOCATIONS.body, path.slice(0, end)) + MEMBER_SEPARATOR;
  return Object.keys(values).some((key) => key.startsWith(prefix));
}

function parentOf(path: string): string | undefined {
  const end = path.lastIndexOf(MEMBER_SEPARATOR);
  return end < 0 ? undefined : path.slice(0, end);
}

function relativePath(parent: string, path: string): string | undefined {
  const prefix = parent + MEMBER_SEPARATOR;
  return parent && path.startsWith(prefix) ? path.slice(prefix.length) : undefined;
}

function containerRequired(contract: LoadedOperationContract, path: string | undefined): boolean {
  if (path === undefined) return true;
  if (path.endsWith(ARRAY_SUFFIX)) return false;
  const members = contract.body?.members;
  const descriptor = members === undefined ? null : requestDescriptorAt(members, path);
  if (descriptor !== null && "required" in descriptor && descriptor.required) return containerRequired(contract, parentOf(path));
  const wrapper = (contract.requiredWrappers ?? []).find((entry) => entry.path === path);
  if (wrapper?.when === wrapperWhen.always) return true;
  return wrapper?.when === wrapperWhen.parent_present && containerRequired(contract, parentOf(path));
}

function discriminatorRequired(contract: LoadedOperationContract, definition: DiscriminatorDefinition): boolean {
  return containerRequired(contract, parentOf(definition.path));
}

export function deriveDirectDiscriminators(contract: LoadedOperationContract, enums: ReadonlyMap<number, RequestEnum>, values: Record<string, unknown>, known: ReadonlySet<string>, violations: CollectedViolation[], standIns?: ComposeRequestInput["stand_ins"]): void {
  const definitions = contract.requestDiscriminators ?? [];
  const scoped = slotRead(values);
  const read: ScopeRead = (path) => readOwnDataValue(values, address(LOCATIONS.body, path));
  for (const definition of definitions) {
    const key = address(LOCATIONS.body, definition.path);
    if (!known.has(key)) continue;
    if (!discriminatorApplies(definitions, definition, scoped)) { outsideScope(contract, definition, scoped, read, violations); continue; }
    if (definition.ownership === ownership.derived) {
      if (!parentPresent(definition.path, values)) continue;
      values[key] = definition.derivedValue;
    }
    const found = readOwnDataValue(values, key);
    if (!found.present) {
      if (parentPresent(definition.path, values) || discriminatorRequired(contract, definition)) violations.push(bodyViolation(contract, key, definition.path, codes.missing_required));
      continue;
    }
    branchValues(contract, enums, definition, found.value, read, (path) => address(LOCATIONS.body, path), violations, standIns);
  }
}

export function validateNestedDiscriminators(contract: LoadedOperationContract, enums: ReadonlyMap<number, RequestEnum>, body: unknown, known: ReadonlySet<string>, violations: CollectedViolation[], standIns?: ComposeRequestInput["stand_ins"]): void {
  const definitions = contract.requestDiscriminators ?? [];
  for (const definition of definitions) {
    const key = address(LOCATIONS.body, definition.path);
    if (known.has(key)) continue;
    const leaf = definition.path.split(MEMBER_SEPARATOR).at(-1)!;
    const parentPath = definition.path.includes(MEMBER_SEPARATOR) ? definition.path.slice(0, definition.path.lastIndexOf(MEMBER_SEPARATOR)) : "";
    const found = contexts(body, definition.path);
    if (!found.length) {
      if (discriminatorRequired(contract, definition) && discriminatorApplies(definitions, definition, (path) => dotted(body, path))) violations.push(bodyViolation(contract, key, definition.path, codes.missing_required));
      continue;
    }
    for (const { container, elements } of found) {
      const read: ScopeRead = (path) => {
        const relative = relativePath(parentPath, path);
        return relative === undefined ? dotted(body, path) : dotted(container, relative);
      };
      const scoped = contextRead(body, elements, dotted);
      let selected = readOwnDataValue(container, leaf);
      if (definition.derivedValue !== undefined && selected.present) {
        const violation = fixedViolation(key, definition.path, definition.derivedValue, selected.value);
        if (violation !== undefined) { violations.push(violation); continue; }
        delete container[leaf];
        selected = readOwnDataValue(container, leaf);
      }
      if (!discriminatorApplies(definitions, definition, scoped)) { outsideScope(contract, definition, scoped, read, violations); continue; }
      if (definition.ownership === ownership.derived) {
        place(container, leaf, definition.derivedValue);
        selected = { present: true, value: definition.derivedValue };
      }
      if (!selected.present) { violations.push(bodyViolation(contract, key, definition.path, codes.missing_required)); continue; }
      branchValues(contract, enums, definition, selected.value, read, (path) => relativePath(parentPath, path) ?? path, violations, standIns);
    }
  }
}

export function validateMemberGroups(contract: LoadedOperationContract, body: unknown, violations: CollectedViolation[]): void {
  for (const group of contract.memberGroups ?? []) {
    const leaves = group.members.map((member) => ({ member, leaf: member.split(MEMBER_SEPARATOR).at(-1)! }));
    const parents = containers(body, group.members[0]!);
    const atRoot = !group.members[0]!.includes(MEMBER_SEPARATOR);
    for (const parent of parents.length === 0 && atRoot && !isPlainJsonObject(body) ? [Object.create(null) as Record<string, unknown>] : parents) {
      const present = leaves.filter(({ leaf }) => readOwnDataValue(parent, leaf).present);
      if (present.length === 1 || present.length === 0 && group.choose === groupChoose.at_most_one) continue;
      const code = present.length === 0 ? codes.member_group_missing : codes.members_exclusive;
      for (const { member } of present.length === 0 ? leaves : present) violations.push({ key: address(LOCATIONS.body, member), path: member, code, members: group.members });
    }
  }
}

export function validateWrappers(contract: LoadedOperationContract, body: unknown, violations: CollectedViolation[]): void {
  for (const wrapper of contract.requiredWrappers ?? []) {
    const key = address(LOCATIONS.body, wrapper.path);
    const parents = containers(body, wrapper.path);
    if (!parents.length) {
      if (wrapper.when === wrapperWhen.always) violations.push(bodyViolation(contract, key, wrapper.path, codes.missing_required));
      continue;
    }
    const { array, name: leaf } = arrayPart(wrapper.path.split(MEMBER_SEPARATOR).at(-1)!);
    if (parents.some((parent) => { const found = readOwnDataValue(parent, leaf); return !found.present || array && !Array.isArray(found.value); })) violations.push(bodyViolation(contract, key, wrapper.path, codes.missing_required));
  }
}
