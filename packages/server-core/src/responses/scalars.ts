import { contractsConfig } from "../contracts/config.js";
import type { JsonScalar, ResponseDescriptor, ResponseMember, ScalarCoercion, ScalarType } from "../contracts/index.js";
import type { ProjectionContext } from "./types.js";
import { ContractViolation } from "./errors.js";
import { NULL_JSON_BYTES } from "./budget.js";
import { accountScalar, addScalarBytes } from "./budget.js";
import { isPlainJsonObject, ownDataKeys, ownDataValue } from "../contracts/index.js";
import { pattern } from "../shared/pattern.js";
import { shared } from "../shared/config.js";
import { responsesConfig } from "./config.js";

const canonicalBase10Integer = pattern(shared.patterns.decimal_integer);
const booleanStrings: Readonly<Record<string, boolean>> = responsesConfig.projection.boolean_strings;
const coercedTypes: Readonly<Record<ScalarCoercion, string>> = contractsConfig.grammar.coercions;
const memberTypes = shared.contract.member_types;

function coerced(coercion: ScalarCoercion | undefined, rawValue: unknown): unknown {
  if (coercion === undefined || typeof rawValue !== "string") {
    return rawValue;
  }
  if (coercedTypes[coercion] === memberTypes.boolean) {
    if (!Object.hasOwn(booleanStrings, rawValue)) {
      throw new ContractViolation();
    }
    return booleanStrings[rawValue];
  }
  if (!canonicalBase10Integer.test(rawValue)) {
    throw new ContractViolation();
  }
  const parsed = Number(rawValue);
  if (!Number.isSafeInteger(parsed) || String(parsed) !== rawValue) {
    throw new ContractViolation();
  }
  return parsed;
}

export function projectScalarValue(type: ScalarType, value: unknown, ctx: ProjectionContext): unknown {
  if (type === memberTypes.string) {
    if (typeof value !== "string") {
      throw new ContractViolation();
    }
    accountScalar(ctx, value);
    return value;
  }
  if (type === memberTypes.boolean) {
    if (typeof value !== "boolean") {
      throw new ContractViolation();
    }
    accountScalar(ctx, value);
    return value;
  }
  if (type === memberTypes.integer) {
    if (typeof value !== "number" || !Number.isFinite(value) || !Number.isInteger(value)) {
      throw new ContractViolation();
    }
    accountScalar(ctx, value);
    return value;
  }
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new ContractViolation();
  }
  accountScalar(ctx, value);
  return value;
}

export function normalizeDescriptorScalar(
  descriptor: ResponseDescriptor | ResponseMember,
  rawValue: unknown,
  ctx: ProjectionContext,
): unknown {
  const projected = projectScalarValue(descriptor.type as ScalarType, coerced(descriptor.coercion, rawValue), ctx);
  if (descriptor.enum_ref !== undefined) {
    const enumDocument = ctx.enums.get(descriptor.enum_ref);
    if (enumDocument === undefined || (enumDocument.closed && !enumDocument.values.some((entry) => entry === projected))) {
      throw new ContractViolation();
    }
  }
  return projected;
}

function projectDynamicScalar(value: unknown, ctx: ProjectionContext): JsonScalar {
  if (value === null) {
    addScalarBytes(ctx, NULL_JSON_BYTES);
    return null;
  }
  if (typeof value === "string" || typeof value === "boolean") {
    accountScalar(ctx, value);
    return value;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    accountScalar(ctx, value);
    return value;
  }
  throw new ContractViolation();
}

export function projectDynamicScalarRecord(rawValue: unknown, ctx: ProjectionContext): unknown {
  if (!isPlainJsonObject(rawValue)) {
    throw new ContractViolation();
  }
  const keys = ownDataKeys(rawValue);
  if (keys === undefined) {
    throw new ContractViolation();
  }
  const output: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  for (const key of keys) {
    const found = ownDataValue(rawValue, key);
    if (found?.present !== true) {
      throw new ContractViolation();
    }
    Object.defineProperty(output, key, {
      value: projectDynamicScalar(found.value, ctx),
      enumerable: true,
      writable: false,
      configurable: false,
    });
  }
  return Object.freeze(output);
}
