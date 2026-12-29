import { isObject, type JsonObject } from "../../shared/json.js";
import { isNonblankString } from "../validation/json.js";
import selector from "../../../config/contracts/selector.json" with { type: "json" };

const presence: readonly string[] = Object.values(selector.presence);

function exact(value: JsonObject, keys: readonly string[]): boolean {
  return Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

function condition(value: unknown): boolean {
  if (!isObject(value) || !isNonblankString(value.name) || !isNonblankString(value.location) || !selector.locations.includes(value.location)) return false;
  return value.operator === selector.equals ? exact(value, selector.keys.equality) && isNonblankString(value.value)
    : exact(value, selector.keys.presence) && isNonblankString(value.operator) && presence.includes(value.operator);
}

export function selectsPlainRequest(value: JsonObject | undefined): boolean {
  if (value === undefined) return false;
  if (Array.isArray(value.conditions)) return value.conditions.every((entry) => isObject(entry) && entry.operator === selector.presence.absent);
  return value.value === null;
}

export function validSelector(value: unknown): value is JsonObject {
  if (!isObject(value)) return false;
  if (exact(value, selector.keys.conditional)) return Array.isArray(value.conditions) && value.conditions.every(condition);
  return exact(value, selector.keys.flag) && isNonblankString(value.flag) &&
    (value.value === null || isNonblankString(value.value)) && selector.values.includes(value.value);
}
