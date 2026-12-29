import { isPlainJsonObject, readOwnDataValue } from "../contracts/index.js";
import { dataKeys, place } from "./json.js";
import { MEMBER_SEPARATOR, indexPath, memberPath, memberPrefix } from "../shared/addresses.js";
import { shared } from "../shared/config.js";
import { requestsConfig } from "./config.js";
import { unknownMember, violationOf } from "./refusal.js";
import type { CollectedViolation, ResolvedDescriptor, ResolvedMember } from "./types.js";

const codes = requestsConfig.violations.codes;
const memberTypes = shared.contract.member_types;

export function normalizeStructure(value: unknown, descriptor: ResolvedDescriptor, key: string, path: string, violations: CollectedViolation[]): unknown {
  if (descriptor.type === memberTypes.dynamic_scalar || descriptor.type === memberTypes.discriminated_scalar) return value;
  if (descriptor.type === memberTypes.array && descriptor.items && Array.isArray(value)) return value.map((entry, index) => normalizeStructure(entry, descriptor.items!, key, indexPath(path, index), violations));
  if (!descriptor.members || !isPlainJsonObject(value)) return value;
  const declared = new Map(descriptor.members.map((member) => [member.name, member]));
  const output = Object.create(null) as Record<string, unknown>;
  for (const name of dataKeys(value)) {
    const raw = readOwnDataValue(value, name).value;
    const member = declared.get(name);
    const prefix = memberPrefix(name);
    const branch = descriptor.members.filter((entry) => entry.name.startsWith(prefix)).map((entry) => ({ ...entry, name: entry.name.slice(prefix.length) }));
    const normalized = member ? normalizeStructure(raw, member, key, memberPath(path, name), violations)
      : branch.length && isPlainJsonObject(raw) ? normalizeStructure(raw, { type: memberTypes.object as ResolvedDescriptor["type"], members: branch }, key, memberPath(path, name), violations) : raw;
    if (!place(output, name, normalized)) violations.push({ key, path: memberPath(path, name), code: codes.malformed_value });
  }
  return output;
}

export function validateUnknownMembers(value: object, members: readonly ResolvedMember[], key: string, path: string, violations: CollectedViolation[]): void {
  const branches = new Map<string, ResolvedMember[]>();
  for (const member of members) {
    const [head, ...tail] = member.name.split(MEMBER_SEPARATOR);
    if (!head) continue;
    const existing = branches.get(head) ?? [];
    existing.push(tail.length ? { ...member, name: tail.join(MEMBER_SEPARATOR) } : member);
    branches.set(head, existing);
  }
  for (const name of dataKeys(value)) {
    const branch = branches.get(name);
    if (!branch) { violations.push(unknownMember(key, memberPath(path, name), members.map((member) => member.name))); continue; }
    if (members.some((member) => member.name === name)) continue;
    const nested = readOwnDataValue(value, name).value;
    if (!isPlainJsonObject(nested)) { violations.push(violationOf({ type: memberTypes.object as ResolvedDescriptor["type"] }, key, memberPath(path, name), codes.wrong_type)); continue; }
    validateUnknownMembers(nested, branch, key, memberPath(path, name), violations);
  }
}
