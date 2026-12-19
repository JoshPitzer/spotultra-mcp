import { isObject, pattern, shared } from "@spotultra/server-core";
import { operationsConfig } from "./config.js";

const identifier = pattern(operationsConfig.schema.identifier);

export function exact(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return isObject(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

export function word(value: unknown): value is string {
  return typeof value === "string" && identifier.test(value) && !shared.addresses.reserved_member_names.includes(value);
}
