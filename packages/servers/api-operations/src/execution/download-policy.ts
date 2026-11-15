import { isBinaryResponse } from "./projection.js";
import type { ResolvedOperation } from "./resolve.js";

function downloadVariants(operation: ResolvedOperation) {
  return operation.contract.responseVariants.filter((variant) => isBinaryResponse(operation.contract, variant.status));
}

export function downloadDeclarations(operation: ResolvedOperation): readonly Readonly<Record<string, unknown>>[] {
  return downloadVariants(operation).map((variant) => ({ status: variant.status, ...(variant.privateArtifactOutput ? { logical_filename: variant.privateArtifactOutput.logicalFilename } : {}) }));
}
