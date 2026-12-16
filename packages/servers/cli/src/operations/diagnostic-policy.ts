import { executionConfig, type OperationCorpus, type ServiceDiagnostics } from "@spotultra/server-core";
import { refuse } from "../shared/errors.js";
import type { CheckedOperations } from "./bindings.js";

export type DiagnosticPolicy = ServiceDiagnostics["analysis_services"];

export async function loadDiagnosticPolicy(corpus: OperationCorpus, _checked: CheckedOperations): Promise<DiagnosticPolicy> {
  if (!corpus.diagnostics?.analysis_services) refuse(executionConfig.service_errors.invalid);
  return corpus.diagnostics.analysis_services;
}
