import { type OperationCorpus, type ServiceDiagnostics } from "@spotultra/server-core";

export type DiagnosticPolicy = ServiceDiagnostics["analysis_services"];

export async function loadDiagnosticPolicy(corpus: OperationCorpus): Promise<DiagnosticPolicy> {
  return corpus.diagnostics.analysis_services;
}
