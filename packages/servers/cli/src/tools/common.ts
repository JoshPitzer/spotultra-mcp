import { isObject, type JsonObject } from "@spotultra/server-core";
import { isGuid } from "../layout/paths.js";
import { body, failureOf, read, type Call, type Reply } from "../operations/call.js";
import { operationsConfig } from "../operations/config.js";
import { operationFor, slotValues, type Columns } from "../operations/table.js";
import { errors, refuse } from "../shared/errors.js";
import { failed, StepFailure, type StepContext } from "../work/steps.js";

export type Target = {
  readonly workspace: string;
  readonly item: string;
};

export function guidArgument(step: StepContext, name: string): string {
  const value = step.args[name];
  if (!isGuid(value)) refuse(errors.input_invalid, name);
  return value;
}

export function target(step: StepContext): Target {
  return { workspace: guidArgument(step, operationsConfig.arguments.workspace), item: guidArgument(step, operationsConfig.arguments.item) };
}

export function failure(answer: Reply): never {
  throw new StepFailure(failed(failureOf(answer)));
}

export async function isPersonal(call: Call, workspace: string): Promise<boolean> {
  const operation = operationFor(call.operations.read_workspace, false);
  const answer = await read(call, operation, slotValues(operation, { workspace }));
  if (!answer.ok) failure(answer);
  const value = await body(call, answer);
  const { member, value: personal } = call.policies.responses.personal;
  return isObject(value) && value[member] === personal;
}

export async function readFor(call: Call, columns: Columns, on: Target, extra: JsonObject = {}): Promise<Reply> {
  const operation = operationFor(columns, await isPersonal(call, on.workspace));
  return read(call, operation, slotValues(operation, { ...on, ...extra }));
}
