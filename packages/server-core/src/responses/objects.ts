import type { ResponseDescriptor, ResponseMember } from "../contracts/index.js";
import { isPlainJsonObject } from "../contracts/index.js";
import type { ProjectionContext } from "./types.js";
import { consumeWorkUnit } from "./budget.js";
import { discriminatedScalarType } from "./discriminators.js";
import { readMemberWithAliases } from "./members.js";
import { ContractViolation, projectAtPath } from "./errors.js";
import { branchNeeded, credentialWithheld } from "./selection.js";
import { emitMember } from "./structure.js";
import { LOCATION_SEPARATOR, MEMBER_SEPARATOR } from "../shared/addresses.js";
import { shared } from "../shared/config.js";

const memberTypes = shared.contract.member_types;

export type MemberProjector = (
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
    const memberPrefix = prefix.endsWith(LOCATION_SEPARATOR) ? `${prefix}${member.name}` : `${prefix}${MEMBER_SEPARATOR}${member.name}`;
    if (!branchNeeded(memberPrefix, context.selected)) {
      continue;
    }
    consumeWorkUnit(context);
    const raw = readMemberWithAliases(rawValue, member, memberPrefix, context.nullableContainers);
    if (raw.kind === "container_mismatch") {
      throw new ContractViolation();
    }
    if (raw.kind === "inactive_nullable") {
      continue;
    }
    if (raw.kind === "absent") {
      if (member.type === memberTypes.discriminated_scalar && discriminatedScalarType(rawValue, member, context) === undefined) {
        continue;
      }
      if (member.alwaysPresent === true) {
        throw new ContractViolation(memberPrefix);
      }
      continue;
    }
    const projected = projectAtPath(memberPrefix, () => projectMember(memberPrefix, member, raw.value, rawValue, context));
    if (!credentialWithheld(memberPrefix, context.withheld)) {
      emitMember(output, member, memberPrefix, projected);
    }
  }
  return output;
}
