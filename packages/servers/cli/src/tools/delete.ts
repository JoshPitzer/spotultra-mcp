import { notFoundReply, withCall, write } from "../operations/call.js";
import { operationFor, operations, slotValues } from "../operations/table.js";
import { errors, stepError } from "../shared/errors.js";
import { completed, failed, uncertain, type Final, type StepContext } from "../work/steps.js";
import { isPersonal, readFor, target } from "./common.js";
import { endOf } from "./ends.js";

export async function deleteModel(step: StepContext): Promise<Final> {
  const on = target(step);
  return withCall(step.environment, undefined, async (call) => {
    const operation = operationFor(operations.delete_model, await isPersonal(call, on.workspace));
    const answer = await write(call, operation, slotValues(operation, on));
    return answer.ok ? completed() : endOf(answer);
  });
}

export async function settleDelete(step: StepContext): Promise<Final> {
  const on = target(step);
  return withCall(step.environment, undefined, async (call) => {
    const answer = await readFor(call, operations.read_model, on);
    if (answer.ok) return failed(stepError(errors.change_not_made));
    return notFoundReply(answer) ? completed() : uncertain(stepError(errors.work_interrupted));
  });
}
