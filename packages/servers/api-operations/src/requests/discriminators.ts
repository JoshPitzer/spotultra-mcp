import { isPlainJsonObject, type DiscriminatorBranch, type DiscriminatorDefinition, type LoadedOperationContract, readOwnDataValue, requestDescriptorAt } from "../contracts/index.js";
import { ARRAY_SUFFIX, LOCATIONS, MEMBER_SEPARATOR, address, arrayPart } from "../shared/addresses.js";
import { requestsConfig } from "./config.js";
import { dotted, place } from "./json.js";
import type { RequestEnum, RequestViolation } from "./types.js";
import { formatHolds } from "./validation.js";

const { codes, bounds } = requestsConfig.violations;

function containers(body: unknown, path: string): readonly Record<string, unknown>[] {
  let level: unknown[] = [body];
  for (const part of path.split(MEMBER_SEPARATOR).slice(0, -1)) {
    const { array, name } = arrayPart(part);
    const next: unknown[] = [];
    for (const container of level) {
      const found = dotted(container, name);
      if (!found.present) continue;
      if (array && Array.isArray(found.value)) next.push(...found.value);
      else if (!array) next.push(found.value);
    }
    level = next;
  }
  return level.filter(isPlainJsonObject);
}

function unlistedPermitted(contract: LoadedOperationContract, enums: ReadonlyMap<number, RequestEnum>, definition: DiscriminatorDefinition, selected: unknown): boolean {
  const members = contract.body?.members;
  const enumRef = members === undefined ? undefined : requestDescriptorAt(members, definition.path)?.enum_ref;
  const document = enumRef === undefined ? undefined : enums.get(enumRef);
  return document !== undefined && (document.closed === false || document.values.some((value) => value === selected));
}

const NO_MEMBERS: Pick<DiscriminatorBranch, "members" | "required" | "memberTypes"> = Object.freeze({ members: Object.freeze([]), required: Object.freeze([]) });

function branchValues(contract: LoadedOperationContract, enums: ReadonlyMap<number, RequestEnum>, definition: DiscriminatorDefinition, selected: unknown, read: (path: string) => { present: boolean; value: unknown }, violations: RequestViolation[]): void {
  const key = address(LOCATIONS.body, definition.path);
  const listed = definition.branches.find((entry) => entry.value === selected);
  if (!listed && !unlistedPermitted(contract, enums, definition, selected)) { violations.push({ key, path: definition.path, code: codes.value_not_permitted }); return; }
  const branch = listed ?? NO_MEMBERS;
  for (const member of branch.required) if (!read(member).present) violations.push({ key: address(LOCATIONS.body, member), path: member, code: codes.missing_required });
  const active = new Set(branch.members);
  for (const other of definition.branches) {
    if (other === branch) continue;
    for (const member of other.members) if (!active.has(member) && read(member).present) violations.push({ key: address(LOCATIONS.body, member), path: member, code: codes.unknown_member });
  }
  for (const member of branch.memberTypes ?? []) {
    const found = read(member.path);
    if (!found.present) continue;
    const matches = member.type === "integer" ? typeof found.value === "number" && Number.isSafeInteger(found.value) : member.type === "number" ? typeof found.value === "number" && Number.isFinite(found.value) : typeof found.value === member.type;
    if (!matches) violations.push({ key: address(LOCATIONS.body, member.path), path: member.path, code: codes.wrong_type });
    else if (member.format !== undefined && !formatHolds(found.value, member.format)) violations.push({ key: address(LOCATIONS.body, member.path), path: member.path, code: codes.constraint_violated, bound: bounds.format });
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

function containerRequired(contract: LoadedOperationContract, path: string | undefined): boolean {
  if (path === undefined) return true;
  if (path.endsWith(ARRAY_SUFFIX)) return false;
  const members = contract.body?.members;
  const descriptor = members === undefined ? null : requestDescriptorAt(members, path);
  if (descriptor !== null && "required" in descriptor && descriptor.required) return containerRequired(contract, parentOf(path));
  const wrapper = (contract.requiredWrappers ?? []).find((entry) => entry.path === path);
  if (wrapper?.when === "always") return true;
  return wrapper?.when === "parent_present" && containerRequired(contract, parentOf(path));
}

function discriminatorRequired(contract: LoadedOperationContract, definition: DiscriminatorDefinition): boolean {
  return containerRequired(contract, parentOf(definition.path));
}

export function deriveDirectDiscriminators(contract: LoadedOperationContract, enums: ReadonlyMap<number, RequestEnum>, values: Record<string, unknown>, known: ReadonlySet<string>, supplied: ReadonlySet<string>, violations: RequestViolation[]): void {
  for (const definition of contract.requestDiscriminators ?? []) {
    const key = address(LOCATIONS.body, definition.path);
    if (!known.has(key)) continue;
    if (definition.ownership === "derived") {
      if (supplied.has(key)) violations.push({ key, path: definition.path, code: codes.unknown_member });
      if (!parentPresent(definition.path, values)) continue;
      values[key] = definition.derivedValue;
    }
    const found = readOwnDataValue(values, key);
    if (!found.present) {
      if (parentPresent(definition.path, values) || discriminatorRequired(contract, definition)) violations.push({ key, path: definition.path, code: codes.missing_required });
      continue;
    }
    branchValues(contract, enums, definition, found.value, (path) => readOwnDataValue(values, address(LOCATIONS.body, path)), violations);
  }
}

export function validateNestedDiscriminators(contract: LoadedOperationContract, enums: ReadonlyMap<number, RequestEnum>, body: unknown, known: ReadonlySet<string>, violations: RequestViolation[]): void {
  for (const definition of contract.requestDiscriminators ?? []) {
    const key = address(LOCATIONS.body, definition.path);
    if (known.has(key)) continue;
    const leaf = definition.path.split(MEMBER_SEPARATOR).at(-1)!;
    const parentPath = definition.path.includes(MEMBER_SEPARATOR) ? definition.path.slice(0, definition.path.lastIndexOf(MEMBER_SEPARATOR)) : "";
    const foundContainers = containers(body, definition.path);
    if (!foundContainers.length) {
      if (discriminatorRequired(contract, definition)) violations.push({ key, path: definition.path, code: codes.missing_required });
      continue;
    }
    for (const container of foundContainers) {
      let selected = readOwnDataValue(container, leaf);
      if (definition.ownership === "derived") {
        if (selected.present) { violations.push({ key, path: definition.path, code: codes.unknown_member }); continue; }
        place(container, leaf, definition.derivedValue);
        selected = { present: true, value: definition.derivedValue };
      }
      if (!selected.present) { violations.push({ key, path: definition.path, code: codes.missing_required }); continue; }
      branchValues(contract, enums, definition, selected.value, (path) => parentPath && path.startsWith(parentPath + MEMBER_SEPARATOR) ? dotted(container, path.slice(parentPath.length + MEMBER_SEPARATOR.length)) : dotted(body, path), violations);
    }
  }
}

export function validateWrappers(contract: LoadedOperationContract, body: unknown, violations: RequestViolation[]): void {
  for (const wrapper of contract.requiredWrappers ?? []) {
    const key = address(LOCATIONS.body, wrapper.path);
    const parents = containers(body, wrapper.path);
    if (!parents.length) {
      if (wrapper.when === "always") violations.push({ key, path: wrapper.path, code: codes.missing_required });
      continue;
    }
    const { array, name: leaf } = arrayPart(wrapper.path.split(MEMBER_SEPARATOR).at(-1)!);
    if (parents.some((parent) => { const found = readOwnDataValue(parent, leaf); return !found.present || array && !Array.isArray(found.value); })) violations.push({ key, path: wrapper.path, code: codes.missing_required });
  }
}
