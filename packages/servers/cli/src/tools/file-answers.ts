import { itemFolder } from "../layout/paths.js";
import { failureOf, list, read, type Call, type Reply } from "../operations/call.js";
import { operationFor, type Columns } from "../operations/table.js";
import { fileAnswer } from "../work/answers.js";
import { failed, requireSubject, StepFailure, type StepContext } from "../work/steps.js";
import { type Target } from "./common.js";

export async function fileItem(step: StepContext, on: Target, place: readonly string[], answer: { readonly answer: unknown } | { readonly error: string }): Promise<void> {
  await fileAnswer(step, place, [...itemFolder(requireSubject(step), on.item), ...place], answer);
}

export async function fileFailure(step: StepContext, on: Target, place: readonly string[], answer: Reply): Promise<never> {
  const error = failureOf(answer);
  await fileItem(step, on, place, { error: error.message });
  throw new StepFailure(failed(error));
}

export async function fileSharedRefusal(step: StepContext, place: readonly string[], answer: Reply): Promise<void> {
  await fileAnswer(step, place.slice(-1), place, { error: failureOf(answer).message });
}

type SharedList = { readonly records: readonly unknown[] } | { readonly refused: Reply };

export async function fileSharedList(step: StepContext, call: Call, columns: Columns, place: readonly string[], fileRefusal: boolean): Promise<SharedList> {
  const answer = await read(call, operationFor(columns, false), {});
  if (!answer.ok) {
    if (fileRefusal) await fileSharedRefusal(step, place, answer);
    return { refused: answer };
  }
  const records = await list(call, answer);
  await fileAnswer(step, place.slice(-1), place, { answer: records });
  return { records };
}
