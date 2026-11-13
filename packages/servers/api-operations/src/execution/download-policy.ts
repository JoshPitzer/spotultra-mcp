import type { OperationExecutorInput } from "../ports/index.js";
import { executionConfig } from "./config.js";
import { OperationExecutorError } from "./errors.js";
import { isBinaryResponse } from "./projection.js";
import type { ResolvedOperation } from "./resolve.js";

const codes = executionConfig.codes;

function downloadVariants(operation: ResolvedOperation) {
  return operation.contract.responseVariants.filter((variant) => isBinaryResponse(operation.contract, variant.status));
}

export function downloadsUnconfigured(): OperationExecutorError {
  return new OperationExecutorError(codes.downloads_unconfigured, { message: executionConfig.downloads.unconfigured_message });
}

export function requireDownloads(input: OperationExecutorInput, operation: ResolvedOperation): void {
  if (!input.downloads && downloadVariants(operation).length > 0) throw downloadsUnconfigured();
}

export function downloadDeclarations(operation: ResolvedOperation): readonly Readonly<Record<string, unknown>>[] {
  return downloadVariants(operation).map((variant) => ({ status: variant.status, ...(variant.privateArtifactOutput ? { logical_filename: variant.privateArtifactOutput.logicalFilename } : {}) }));
}
