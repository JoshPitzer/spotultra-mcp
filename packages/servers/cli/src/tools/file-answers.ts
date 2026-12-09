import { itemFolder } from "../layout/paths.js";
import { failureOf, type Reply } from "../operations/call.js";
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
