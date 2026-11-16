import { catalogConfig } from "../catalog/config.js";
import { executionConfig } from "../execution/config.js";
import { planningConfig } from "../planning/config.js";
import { ApiOperationsError } from "../shared/errors.js";
import { isObject } from "../shared/json.js";
import type { JsonObject, JsonValue } from "../shared/json.js";
import { serverConfig } from "./config.js";

const { errors, schema } = serverConfig;

const owners: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {
  catalog: catalogConfig.limits,
  projection: executionConfig.settings.limits.projection,
  planning: planningConfig.limits,
};

function limitAt(address: JsonValue | undefined): number {
  const [owner, name, ...rest] = typeof address === "string" ? address.split(schema.owner_separator) : [];
  const value = owner === undefined || name === undefined || rest.length > 0 ? undefined : owners[owner]?.[name];
  if (typeof value !== "number") throw new ApiOperationsError(errors.schema_limit_unknown.code, errors.schema_limit_unknown.message);
  return value;
}

function stated(value: JsonValue): JsonValue {
  if (Array.isArray(value)) return value.map(stated);
  if (!isObject(value)) return value;
  const keys = Object.keys(value);
  if (keys.length === 1 && keys[0] === schema.limit_reference) return limitAt(value[schema.limit_reference]);
  return Object.fromEntries(Object.entries(value).map(([key, member]) => [key, stated(member)]));
}

export function advertisedSchema(inputSchema: JsonObject): JsonObject {
  return stated(inputSchema) as JsonObject;
}
