import { isObject } from "@spotultra/server-core";
import { body, read, type Call } from "../operations/call.js";
import { operationFor, slotValues } from "../operations/table.js";
import { failure, type Target } from "./common.js";
import type { RefreshPolicy } from "../operations/refresh-policy.js";

export async function refreshable(call: Call, on: Target, personal: boolean, policy: RefreshPolicy): Promise<boolean> {
  const operation = operationFor(call.operations.read_model, personal);
  const answer = await read(call, operation, slotValues(operation, on));
  if (!answer.ok) failure(answer);
  const model = await body(call, answer);
  const refused = policy.not_refreshable;
  return !(isObject(model) && model[refused.member] === refused.value);
}
