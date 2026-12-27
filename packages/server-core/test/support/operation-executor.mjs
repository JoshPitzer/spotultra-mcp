import { createOperationExecutor as assembleExecutor } from "../../dist/src/execution/index.js";
import { requestMember } from "../../dist/src/sources/index.js";
import { createSavedResultStore } from "../../dist/src/storage/results.js";
import { createUncertainWrites } from "../../dist/src/storage/uncertain-writes.js";

export function createOperationExecutor(input, uncertainRoot) {
  return assembleExecutor(input, requestMember, createSavedResultStore(input.limits), createUncertainWrites(uncertainRoot));
}
