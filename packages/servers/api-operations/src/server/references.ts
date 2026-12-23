import { isObject, type JsonObject, type JsonValue } from "@spotultra/server-core";
import { planningConfig } from "../planning/config.js";
import type { ApiOperationsRuntime } from "../runtime.js";

const names = planningConfig.arguments;
const { goal: goalMember } = planningConfig.answers.request;
const { operations: operationsMember } = planningConfig.answers.goal;

export function withOperationIds(runtime: ApiOperationsRuntime, request: JsonObject): JsonObject {
  const resolved = (reference: JsonValue): JsonValue => typeof reference === "string" ? runtime.catalog.resolve(reference) : reference;
  const { [names.id]: id, [goalMember]: goal } = request;
  const operations = isObject(goal) ? goal[operationsMember] : undefined;
  return {
    ...request,
    ...(id === undefined ? {} : { [names.id]: resolved(id) }),
    ...(isObject(goal) && Array.isArray(operations) ? { [goalMember]: { ...goal, [operationsMember]: operations.map(resolved) } } : {}),
  };
}
