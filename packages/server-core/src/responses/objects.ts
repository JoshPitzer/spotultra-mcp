import type { ResponseDescriptor, ResponseMember } from "../contracts/index.js";
import { isOpenObject, isPlainJsonObject } from "../contracts/index.js";
import type { ProjectionContext } from "./types.js";
import { branchType } from "./discriminators.js";
import { readMemberWithAliases } from "./members.js";
import { ContractViolation, projectAtPath } from "./errors.js";
import { branchNeeded, credentialWithheld } from "./selection.js";
import { emitMember } from "./structure.js";
import { LOCATION_SEPARATOR, memberPath } from "../shared/addresses.js";
import { shared } from "../shared/config.js";

const memberTypes = shared.contract.member_types;

type MemberProjector = (
  prefix: string,
  member: ResponseMember,
  rawValue: unknown,
  container: object,
  context: ProjectionContext,
) => unknown;

export function projectDeclaredObject(
  prefix: string,
  descriptor: ResponseDescriptor | ResponseMember,
  rawValue: unknown,
  context: ProjectionContext,
  projectMember: MemberProjector,
): unknown {
  if (!isPlainJsonObject(rawValue) || descriptor.members === undefined) {
    throw new ContractViolation();
  }
  const output = Object.create(null) as Record<string, unknown>;
  for (const member of descriptor.members) {
    const path = prefix.endsWith(LOCATION_SEPARATOR) ? `${prefix}${member.name}` : memberPath(prefix, member.name);
    if (!branchNeeded(path, context.selected)) {
      continue;
    }
    const raw = readMemberWithAliases(rawValue, member, path, context.nullableContainers);
    if (raw.kind === "container_mismatch") {
      throw new ContractViolation();
    }
    if (raw.kind === "inactive_nullable") {
      continue;
    }
    if (raw.kind === "absent") {
      if (member.type === memberTypes.discriminated_scalar && branchType(rawValue, member, context) === undefined) {
        continue;
      }
      if (member.alwaysPresent === true && !isOpenObject(member)) {
        throw new ContractViolation(path);
      }
      continue;
    }
    const projected = projectAtPath(path, () => projectMember(path, member, raw.value, rawValue, context));
    if (projected !== undefined && !credentialWithheld(path, context.withheld)) {
      emitMember(output, member, projected);
    }
  }
  return output;
}
