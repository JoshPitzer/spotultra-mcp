import type { Ajv, ErrorObject } from "ajv";
import { routingConfig } from "./config.js";

const { unique, duplicate, enumeration } = routingConfig.comparisons;
const arrayType = routingConfig.comparisons.array_type as "array";
const booleanType = routingConfig.comparisons.boolean_type as "boolean";

export function keyedUniqueItems(validator: Ajv, keyOf: (value: unknown) => string): void {
  const validate = (required: boolean, data: readonly unknown[]): boolean => {
    if (!required) return true;
    const seen = new Map<string, number>();
    for (let first = data.length - 1; first >= 0; first -= 1) {
      const key = keyOf(data[first]);
      const second = seen.get(key);
      if (second !== undefined) {
        const error: Partial<ErrorObject> = { keyword: unique, message: duplicate.message.replace(duplicate.second_mark, String(second)).replace(duplicate.first_mark, String(first)), params: { [duplicate.first]: first, [duplicate.second]: second } };
        validate.errors = [error];
        return false;
      }
      seen.set(key, first);
    }
    return true;
  };
  validate.errors = [] as Partial<ErrorObject>[];
  validator.removeKeyword(unique);
  validator.addKeyword({ keyword: unique, type: arrayType, schemaType: booleanType, errors: true, validate });
}

export function keyedEnum(validator: Ajv, keyOf: (value: unknown) => string): void {
  const cache = new WeakMap<readonly unknown[], ReadonlySet<string>>();
  const validate = (allowed: readonly unknown[], data: unknown): boolean => {
    let keys = cache.get(allowed);
    if (keys === undefined) {
      keys = new Set(allowed.map(keyOf));
      cache.set(allowed, keys);
    }
    if (keys.has(keyOf(data))) return true;
    validate.errors = [{ keyword: enumeration.keyword, message: enumeration.message, params: { [enumeration.allowed]: allowed } }];
    return false;
  };
  validate.errors = [] as Partial<ErrorObject>[];
  validator.removeKeyword(enumeration.keyword);
  validator.addKeyword({ keyword: enumeration.keyword, schemaType: arrayType, errors: true, validate });
}
