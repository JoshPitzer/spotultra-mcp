import { isObject, type JsonObject } from "@spotultra/server-core";
import { isGuid, itemFolder } from "../layout/paths.js";
import { body, failureOf, read, type Call, type Reply } from "../operations/call.js";
import { operationsConfig } from "../operations/config.js";
import { operationFor, operations, slotValues, type Columns } from "../operations/table.js";
import { errors, refuse } from "../shared/errors.js";
import { fileAnswer } from "../work/answers.js";
import { toolsConfig } from "./config.js";
import { failed, requireSubject, StepFailure, type StepContext } from "../work/steps.js";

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
  const operation = operationFor(operations.read_workspace, false);
  const answer = await read(call, operation, slotValues(operation, { workspace }));
  if (!answer.ok) failure(answer);
  const value = await body(call, answer);
  return isObject(value) && value[operationsConfig.personal.member] === operationsConfig.personal.value;
}

export async function refreshable(call: Call, on: Target, personal: boolean): Promise<boolean> {
  const operation = operationFor(operations.read_model, personal);
  const answer = await read(call, operation, slotValues(operation, on));
  if (!answer.ok) failure(answer);
  const model = await body(call, answer);
  const refused = toolsConfig.refresh.not_refreshable;
  return !(isObject(model) && model[refused.member] === refused.value);
}

export async function readFor(call: Call, columns: Columns, on: Target, extra: JsonObject = {}): Promise<Reply> {
  const operation = operationFor(columns, await isPersonal(call, on.workspace));
  return read(call, operation, slotValues(operation, { ...on, ...extra }));
}

export async function fileItem(step: StepContext, on: Target, place: readonly string[], answer: { readonly answer: unknown } | { readonly error: string }): Promise<void> {
  await fileAnswer(step, place, [...itemFolder(requireSubject(step), on.item), ...place], answer);
}

export async function fileFailure(step: StepContext, on: Target, place: readonly string[], answer: Reply): Promise<never> {
  const error = failureOf(answer);
  await fileItem(step, on, place, { error: error.message });
  throw new StepFailure(failed(error));
}
