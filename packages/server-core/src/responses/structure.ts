import { contractsConfig } from "../contracts/config.js";
import type { ResponseMember } from "../contracts/index.js";
import type { StructuralInsertResult } from "./types.js";
import { ContractViolation } from "./errors.js";
import { isPlainJsonObject, readOwnDataValue } from "../contracts/index.js";
import { MEMBER_SEPARATOR } from "../shared/addresses.js";

const literalNames = contractsConfig.grammar.name_semantics.literal;

export function isSingleCollection(data: unknown, maximumContainers: number): boolean {
  if (Array.isArray(data)) {
    return true;
  }
  if (!isPlainJsonObject(data)) {
    return false;
  }

  let arrays = 0;
  const pending: object[] = [data];
  let visited = 0;
  while (pending.length > 0 && arrays <= 1 && visited < maximumContainers) {
    const current = pending.pop() as object;
    visited += 1;
    for (const key of Object.keys(current)) {
      const value = readOwnDataValue(current, key).value;
      if (Array.isArray(value)) {
        arrays += 1;
        if (arrays > 1) {return false;}
        continue;
      }
      if (isPlainJsonObject(value)) {pending.push(value);}
    }
  }
  return arrays === 1;
}

export function largestArrayLength(data: unknown): number {
  let largest = 0;
  const pending: unknown[] = [data];
  while (pending.length > 0) {
    const current = pending.pop();
    if (Array.isArray(current)) {
      largest = Math.max(largest, current.length);
      for (const entry of current) pending.push(entry);
    } else if (isPlainJsonObject(current)) {
      for (const key of Object.keys(current)) pending.push(readOwnDataValue(current, key).value);
    }
  }
  return largest;
}

function insertStructuralPath(
  target: Record<string, unknown>,
  name: string,
  value: unknown,
): StructuralInsertResult {
  const segments = name.split(MEMBER_SEPARATOR);
  let current = target;
  for (let index = 0; index < segments.length - 1; index += 1) {
    const segment = segments[index] as string;
    const prefix = segments.slice(0, index + 1).join(MEMBER_SEPARATOR);
    const existing = readOwnDataValue(current, segment);
    if (existing.present) {
      if (!isPlainJsonObject(existing.value)) {
        return { outcome: "collision", reason: "non_container", at: prefix };
      }
      current = existing.value as Record<string, unknown>;
      continue;
    }
    const child = Object.create(null) as Record<string, unknown>;
    Object.defineProperty(current, segment, { value: child, enumerable: true, writable: true, configurable: true });
    current = child;
  }
  const leaf = segments.at(-1) as string;
  if (readOwnDataValue(current, leaf).present) {
    return { outcome: "collision", reason: "occupied", at: name };
  }
  Object.defineProperty(current, leaf, { value, enumerable: true, writable: true, configurable: true });
  return { outcome: "inserted" };
}

export function emitMember(
  output: Record<string, unknown>,
  member: ResponseMember,
  memberPath: string,
  projected: unknown,
): void {

  if (member.nameSemantics === literalNames) {
    if (readOwnDataValue(output, member.name).present) {
      throw new ContractViolation(memberPath);
    }
    Object.defineProperty(output, member.name, {
      value: projected,
      enumerable: true,
      writable: true,
      configurable: true,
    });
    return;
  }
  if (insertStructuralPath(output, member.name, projected).outcome !== "inserted") {
    throw new ContractViolation(memberPath);
  }
}
