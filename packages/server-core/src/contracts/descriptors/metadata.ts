import type { ContractValidationContext } from "../validation/options.js";
import { scalarMatches } from "../schema/scalar.js";
import type { DescriptorType, JsonScalar, RequestDescriptor, RequestDescriptorType, ResponseDescriptor, ScalarCoercion, ScalarType } from "../model/types.js";
import { descriptorsConfig } from "./config.js";
import { CLOSED_KEYS, DESCRIPTOR_TYPES, KEYS, REQUEST_DESCRIPTOR_TYPES, SCALAR_TYPES, TYPES } from "../schema/vocabulary.js";
import { fail } from "../validation/errors.js";
import { isFiniteNumber, isJsonScalar, isNonblankString, isNonnegativeInteger, isPlainJsonArray, optionalString, readOwnDataValue, utf8Bytes } from "../validation/json.js";
import { validateName } from "../validation/names.js";

const COERCED_TYPES: Readonly<Record<ScalarCoercion, string>> = descriptorsConfig.grammar.coercions;

export function validateDescriptorMetadata(context: ContractValidationContext, obj: object): void {
  const enumRef = readOwnDataValue(obj, KEYS.enum_ref);
  if (enumRef.present) {
    if (
      typeof enumRef.value !== "number" ||
      !Number.isSafeInteger(enumRef.value) ||
      enumRef.value < 1
    ) {
      fail();
    }
  }

  const minLength = readOwnDataValue(obj, KEYS.min_length);
  const maxLength = readOwnDataValue(obj, KEYS.max_length);
  if (minLength.present && !isNonnegativeInteger(minLength.value)) {
    fail();
  }
  if (maxLength.present && !isNonnegativeInteger(maxLength.value)) {
    fail();
  }
  if (
    minLength.present &&
    maxLength.present &&
    (minLength.value as number) > (maxLength.value as number)
  ) {
    fail();
  }

  const minItems = readOwnDataValue(obj, KEYS.min_items);
  const maxItems = readOwnDataValue(obj, KEYS.max_items);
  if (minItems.present && !isNonnegativeInteger(minItems.value)) {
    fail();
  }
  if (maxItems.present && !isNonnegativeInteger(maxItems.value)) {
    fail();
  }
  if (minItems.present && maxItems.present && (minItems.value as number) > (maxItems.value as number)) {
    fail();
  }

  const minProperties = readOwnDataValue(obj, KEYS.min_properties);
  if (minProperties.present && (!isNonnegativeInteger(minProperties.value) || minProperties.value === 0)) {
    fail();
  }

  const minimum = readOwnDataValue(obj, KEYS.minimum);
  const maximum = readOwnDataValue(obj, KEYS.maximum);
  if (minimum.present && !isFiniteNumber(minimum.value)) {
    fail();
  }
  if (maximum.present && !isFiniteNumber(maximum.value)) {
    fail();
  }
  if (minimum.present && maximum.present && (minimum.value as number) > (maximum.value as number)) {
    fail();
  }

  const exclusiveMinimum = readOwnDataValue(obj, KEYS.exclusive_minimum);
  if (exclusiveMinimum.present) {
    if (typeof exclusiveMinimum.value !== "boolean" || !minimum.present) {
      fail();
    }
  }
  const exclusiveMaximum = readOwnDataValue(obj, KEYS.exclusive_maximum);
  if (exclusiveMaximum.present) {
    if (typeof exclusiveMaximum.value !== "boolean" || !maximum.present) {
      fail();
    }
  }

  const pattern = readOwnDataValue(obj, KEYS.pattern);
  if (pattern.present && !isNonblankString(pattern.value)) {
    fail();
  }

  const notValues = readOwnDataValue(obj, KEYS.not_values);
  if (notValues.present) {
    if (!isPlainJsonArray(notValues.value, context.limits.maxArrayLength) || notValues.value.length === 0) {
      fail();
    }
    for (const entry of notValues.value) {
      if (!isJsonScalar(entry)) {
        fail();
      }
    }
  }

  const rawType = readOwnDataValue(obj, KEYS.type);
  const type = rawType.present ? rawType.value : undefined;
  if ((minLength.present || maxLength.present) && type !== TYPES.string) {
    fail();
  }
  if ((minItems.present || maxItems.present) && type !== TYPES.array) {
    fail();
  }
  if (minProperties.present && type !== TYPES.object) {
    fail();
  }
}

export function responseMetadata(
  context: ContractValidationContext,
  obj: object,
): Pick<ResponseDescriptor, "format" | "enum_ref" | "aliases" | "coercion" | "nullable" | "additionalPropertiesType"> {
  const metadata: {
    format?: string;
    enum_ref?: number;
    aliases?: readonly string[];
    coercion?: ScalarCoercion;
    nullable?: boolean;
    additionalPropertiesType?: ScalarType;
  } = {};
  const nullable = readOwnDataValue(obj, KEYS.nullable);
  if (nullable.present) { if (typeof nullable.value !== "boolean") fail(); metadata.nullable = nullable.value; }
  const additionalType = readOwnDataValue(obj, KEYS.additional_properties_type);
  if (additionalType.present) { if (typeof additionalType.value !== "string" || !SCALAR_TYPES.has(additionalType.value)) fail(); metadata.additionalPropertiesType = additionalType.value as ScalarType; }
  const format = optionalString(obj, KEYS.format);
  if (format !== undefined) {
    metadata.format = format;
  }
  const enumRef = readOwnDataValue(obj, KEYS.enum_ref);
  if (enumRef.present) {
    metadata.enum_ref = enumRef.value as number;
  }
  const aliasesRaw = readOwnDataValue(obj, KEYS.aliases);
  if (aliasesRaw.present) {
    if (!isPlainJsonArray(aliasesRaw.value, context.limits.maxAliases) || aliasesRaw.value.length === 0) {
      fail();
    }
    const aliases: string[] = [];
    const seen = new Set<string>();
    for (const value of aliasesRaw.value) {
      if (!isNonblankString(value) || value.trim() !== value || utf8Bytes(value) > context.limits.maxControlPathBytes) {
        fail();
      }
      validateName(context, value);
      if (seen.has(value)) {
        fail();
      }
      seen.add(value);
      aliases.push(value);
    }
    metadata.aliases = Object.freeze(aliases);
  }
  const coercionRaw = readOwnDataValue(obj, KEYS.coercion);
  if (coercionRaw.present) {
    const coercion = coercionRaw.value as ScalarCoercion;
    if (typeof coercion !== "string" || !Object.hasOwn(COERCED_TYPES, coercion) || readOwnDataValue(obj, KEYS.type).value !== COERCED_TYPES[coercion]) {
      fail();
    }
    metadata.coercion = coercion;
  }
  return Object.freeze(metadata);
}

export function readDescriptorType(obj: object): DescriptorType {
  const { present, value } = readOwnDataValue(obj, KEYS.type);
  if (!present || typeof value !== "string" || !DESCRIPTOR_TYPES.has(value)) {
    fail();
  }
  return value as DescriptorType;
}

export function readRequestDescriptorType(obj: object): RequestDescriptorType {
  const { present, value } = readOwnDataValue(obj, KEYS.type);
  if (!present || typeof value !== "string" || !REQUEST_DESCRIPTOR_TYPES.has(value)) {
    fail();
  }
  return value as RequestDescriptorType;
}

export function requestMetadata(context: ContractValidationContext, obj: object): Omit<RequestDescriptor, "type" | "items" | "members"> {
  const metadata: Record<string, unknown> = {};
  const fixed = readOwnDataValue(obj, KEYS.fixed_value);
  if (fixed.present) {
    const type = readOwnDataValue(obj, KEYS.type).value;
    const matches = fixed.value === null
      ? readOwnDataValue(obj, KEYS.nullable).value === true
      : isJsonScalar(fixed.value) && scalarMatches(type as string, fixed.value as JsonScalar);
    if (!isJsonScalar(fixed.value) || !matches) fail();
    metadata.fixedValue = fixed.value;
  }
  const nullable = readOwnDataValue(obj, KEYS.nullable);
  if (nullable.present) { if (typeof nullable.value !== "boolean") fail(); metadata.nullable = nullable.value; }
  for (const key of CLOSED_KEYS.constraint) {
    const found = readOwnDataValue(obj, key);
    if (!found.present) {
      continue;
    }
    if (key === KEYS.format) {
      if (!isNonblankString(found.value)) {
        fail();
      }
      metadata[key] = found.value;
      continue;
    }
    if (key === KEYS.not_values) {
      if (!isPlainJsonArray(found.value, context.limits.maxArrayLength)) {
        fail();
      }
      metadata[key] = Object.freeze([...found.value]) as readonly JsonScalar[];
      continue;
    }
    metadata[key] = found.value;
  }
  return Object.freeze(metadata) as Omit<RequestDescriptor, "type" | "items" | "members">;
}
