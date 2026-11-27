import type { Ajv, ErrorObject } from "ajv";
import { routingConfig } from "./config.js";

const { unique, duplicate } = routingConfig.comparisons;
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
        const error: Partial<ErrorObject> = { keyword: unique, message: duplicate.message.replace(`{${duplicate.second}}`, String(second)).replace(`{${duplicate.first}}`, String(first)), params: { [duplicate.first]: first, [duplicate.second]: second } };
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
