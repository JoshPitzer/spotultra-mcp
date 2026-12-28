import type { ProjectionContext } from "./types.js";
import type { ResponseDescriptor, ResponseMember, ScalarType } from "../contracts/index.js";
import { isOpenObject, isScalarLeaf } from "../contracts/index.js";
import { ContractViolation } from "./errors.js";
import { NULL_JSON_BYTES } from "./budget.js";
import { isRawJsonArray } from "./json.js";
import { addScalarBytes } from "./budget.js";
import { branchType } from "./discriminators.js";
import { readOwnDataValue } from "../contracts/index.js";
import { normalizeDescriptorScalar, projectDynamicScalarRecord, projectScalarOrNull, projectScalarValue } from "./scalars.js";
import { projectDeclaredObject } from "./objects.js";
import { projectOpenObject } from "./open-objects.js";
import { ARRAY_SUFFIX, INDEX_CLOSE, INDEX_OPEN, RESPONSE_PREFIX, RESPONSE_ROOT } from "../shared/addresses.js";
import { shared } from "../shared/config.js";

const memberTypes = shared.contract.member_types;

function projectArray(
  arrayPath: string,
  itemDescriptor: ResponseDescriptor,
  rawValue: unknown,
  ctx: ProjectionContext,
): unknown[] {
  if (!isRawJsonArray(rawValue)) {
    throw new ContractViolation();
  }
  const length = rawValue.length;
  const limit = Math.min(length, ctx.maxItems);
  if (length > ctx.maxItems) {
    ctx.truncatedSeen.add(arrayPath);
  }
  const elementPrefix = `${arrayPath}${ARRAY_SUFFIX}`;
  const output: unknown[] = [];
  for (let index = 0; index < limit; index += 1) {
    const step = readOwnDataValue(rawValue, String(index));

    try {
      output.push(projectDescriptorAsElement(elementPrefix, itemDescriptor, step.value, ctx));
    } catch (error) {
      if (!(error instanceof ContractViolation)) {throw error;}
      const declared = error.declaredPath ?? error.path;
      const concrete = error.path === undefined
        ? `${arrayPath}${INDEX_OPEN}${index}${INDEX_CLOSE}`
        : `${arrayPath}${INDEX_OPEN}${index}${INDEX_CLOSE}${error.path.slice(elementPrefix.length)}`;
      throw new ContractViolation(concrete, declared);
    }
  }
  return output;
}

function nullAccepted(nullable: boolean | undefined, alwaysPresent: boolean | undefined): boolean {
  return nullable === true || nullable === undefined && alwaysPresent !== true;
}

function projectDescriptorAsElement(
  prefix: string,
  descriptor: ResponseDescriptor,
  rawValue: unknown,
  ctx: ProjectionContext,
): unknown {
  if (rawValue === null && nullAccepted(descriptor.nullable, undefined)) {
    addScalarBytes(ctx, NULL_JSON_BYTES);
    return null;
  }
  if (descriptor.type === memberTypes.dynamic_scalar_record) {
    return projectDynamicScalarRecord(rawValue, ctx);
  }
  if (descriptor.type === memberTypes.array) {
    if (!descriptor.items) {
      throw new ContractViolation();
    }
    return projectArray(prefix, descriptor.items, rawValue, ctx);
  }
  if (isScalarLeaf(descriptor)) {
    return normalizeDescriptorScalar(descriptor, rawValue, ctx);
  }
  if (descriptor.type === memberTypes.object && descriptor.members) {
    return projectDeclaredObject(prefix, descriptor, rawValue, ctx, projectMember);
  }
  if (isOpenObject(descriptor)) {
    return projectOpenObject(prefix, rawValue, ctx) ?? null;
  }
  throw new ContractViolation();
}

function projectMember(
  prefix: string,
  member: ResponseMember,
  rawValue: unknown,
  container: object,
  ctx: ProjectionContext,
): unknown {
  if (rawValue === null && nullAccepted(member.nullable, member.alwaysPresent)) {
    addScalarBytes(ctx, NULL_JSON_BYTES);
    return null;
  }
  if (member.type === memberTypes.array) {
    const items = member.items?.type === memberTypes.discriminated_items ? branchType(container, member, ctx)?.items : member.items;
    if (!items) {
      throw new ContractViolation();
    }
    return projectArray(prefix, items, rawValue, ctx);
  }
  if (isScalarLeaf(member)) {
    return projectScalarOrNull(member, rawValue, ctx);
  }
  if (member.type === memberTypes.object && member.members !== undefined) {
    return projectDeclaredObject(prefix, member, rawValue, ctx, projectMember);
  }
  if (isOpenObject(member)) {
    return projectOpenObject(prefix, rawValue, ctx);
  }
  if (member.type === memberTypes.discriminated_scalar) {
    const concreteType = branchType(container, member, ctx)?.type;
    if (concreteType === undefined || concreteType === memberTypes.array) {
      throw new ContractViolation();
    }
    if (rawValue === null) {
      if (member.alwaysPresent === true) {
        throw new ContractViolation();
      }
      addScalarBytes(ctx, NULL_JSON_BYTES);
      return null;
    }
    return projectScalarValue(concreteType as ScalarType, rawValue, ctx);
  }
  throw new ContractViolation();
}

export function projectRoot(root: ResponseDescriptor, rawResponse: unknown, ctx: ProjectionContext): unknown {
  if (rawResponse === null && root.nullable === true) {
    addScalarBytes(ctx, NULL_JSON_BYTES);
    return null;
  }
  if (root.type === memberTypes.array) {
    if (!root.items) {
      throw new ContractViolation();
    }
    return projectArray(RESPONSE_ROOT, root.items, rawResponse, ctx);
  }
  if (isScalarLeaf(root)) {
    return normalizeDescriptorScalar(root, rawResponse, ctx);
  }
  if (root.type === memberTypes.object && root.members) {
    return projectDeclaredObject(RESPONSE_PREFIX, root, rawResponse, ctx, projectMember);
  }
  throw new ContractViolation();
}

export function isRootBinary(root: ResponseDescriptor): boolean {
  return root.type === memberTypes.binary || (root.type === memberTypes.string && root.binaryFormat);
}
