import { contractsConfig } from "../contracts/config.js";
import type { ResponseMember } from "../contracts/index.js";
import { ContractViolation } from "./primitives.js";
import { isPlainJsonObject, readOwnDataValue, readResponseMemberValue } from "../contracts/index.js";
import { MEMBER_SEPARATOR } from "../shared/addresses.js";

const literalNames = contractsConfig.grammar.literal_name_semantics;

export type ProjectionMemberLookup =
  | ReturnType<typeof readResponseMemberValue>
  | { readonly kind: "inactive_nullable" };

export const INACTIVE_NULLABLE: ProjectionMemberLookup = Object.freeze({ kind: "inactive_nullable" as const });

export function readCandidateWithNullableContainer(
  container: unknown,
  candidate: string,
  canonicalName: string,
  canonicalPath: string,
  nullableContainers: ReadonlySet<string>,
): ProjectionMemberLookup {
  if (!isPlainJsonObject(container)) {return { kind: "container_mismatch" };}
  const exact = readOwnDataValue(container, candidate);
  if (exact.present) {
    if (candidate.includes(MEMBER_SEPARATOR)) {
      const candidateSegments = candidate.split(MEMBER_SEPARATOR);
      const canonicalSegments = canonicalName.split(MEMBER_SEPARATOR);
      const pathPrefix = canonicalPath.slice(0, canonicalPath.length - canonicalName.length);
      let current: unknown = container;
      for (let index = 0; index < candidateSegments.length - 1; index += 1) {
        if (!isPlainJsonObject(current)) {break;}
        const step = readOwnDataValue(current, candidateSegments[index] as string);
        if (!step.present) {break;}
        current = step.value;
        if (current !== null || candidateSegments.length !== canonicalSegments.length) {continue;}
        const logicalPath = `${pathPrefix}${canonicalSegments.slice(0, index + 1).join(MEMBER_SEPARATOR)}`;
        if (nullableContainers.has(logicalPath)) {

          return { kind: "container_mismatch" };
        }
      }
    }
    return exact.value === null && nullableContainers.has(canonicalPath)
      ? INACTIVE_NULLABLE
      : { kind: "present", value: exact.value };
  }
  if (!candidate.includes(MEMBER_SEPARATOR)) {return { kind: "absent" };}

  const candidateSegments = candidate.split(MEMBER_SEPARATOR);
  const canonicalSegments = canonicalName.split(MEMBER_SEPARATOR);
  const pathPrefix = canonicalPath.slice(0, canonicalPath.length - canonicalName.length);
  let current: unknown = container;
  for (let index = 0; index < candidateSegments.length; index += 1) {
    if (!isPlainJsonObject(current)) {return { kind: "container_mismatch" };}
    const step = readOwnDataValue(current, candidateSegments[index] as string);
    if (!step.present) {return { kind: "absent" };}
    current = step.value;
    if (current !== null) {continue;}
    const logicalPath = candidateSegments.length === canonicalSegments.length
      ? `${pathPrefix}${canonicalSegments.slice(0, index + 1).join(MEMBER_SEPARATOR)}`
      : index === candidateSegments.length - 1 ? canonicalPath : undefined;
    if (logicalPath !== undefined && nullableContainers.has(logicalPath)) {
      return INACTIVE_NULLABLE;
    }
  }
  return { kind: "present", value: current };
}

export function readMemberWithAliases(
  container: unknown,
  member: ResponseMember,
  memberPath: string,
  nullableContainers: ReadonlySet<string>,
): ProjectionMemberLookup {

  if (member.nameSemantics === literalNames) {
    if (!isPlainJsonObject(container)) {return { kind: "container_mismatch" };}
    const exact = readOwnDataValue(container, member.name);
    if (!exact.present) {return { kind: "absent" };}
    return exact.value === null && nullableContainers.has(memberPath)
      ? INACTIVE_NULLABLE
      : { kind: "present", value: exact.value };
  }
  const candidates = [member.name, ...(member.aliases ?? [])];
  let found: ProjectionMemberLookup | null = null;
  for (const candidate of candidates) {
    const value = readCandidateWithNullableContainer(
      container,
      candidate,
      member.name,
      memberPath,
      nullableContainers,
    );
    if (value.kind === "container_mismatch") {
      return value;
    }
    if (value.kind !== "absent") {
      if (found !== null) {
        throw new ContractViolation();
      }
      found = value;
    }
  }
  return found ?? { kind: "absent" };
}
