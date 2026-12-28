import { isObject, type JsonObject } from "../../shared/json.js";
import selector from "../../../config/contracts/selector.json" with { type: "json" };

const text = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;

function exact(value: JsonObject, keys: readonly string[]): boolean {
  return Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

function condition(value: unknown): boolean {
  if (!isObject(value) || !text(value.name) || !text(value.location) || !selector.locations.includes(value.location)) return false;
  return value.operator === selector.equals ? exact(value, selector.keys.equality) && text(value.value)
    : exact(value, selector.keys.presence) && text(value.operator) && selector.presence.includes(value.operator);
}

export function sendsNoFlag(value: JsonObject | undefined): boolean {
  return value !== undefined && exact(value, selector.keys.flag) && value.value === null;
}

export function validSelector(value: unknown): value is JsonObject {
  if (!isObject(value)) return false;
  if (exact(value, selector.keys.conditional)) return Array.isArray(value.conditions) && value.conditions.every(condition);
  return exact(value, selector.keys.flag) && text(value.flag) &&
    (value.value === null || text(value.value)) && selector.values.includes(value.value);
}
