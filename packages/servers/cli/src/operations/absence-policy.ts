import { contractsConfig, shared, type OperationCorpus } from "@spotultra/server-core";
import { errors, refuse } from "../shared/errors.js";
import type { CheckedOperations } from "./bindings.js";
import { word } from "./validation.js";

function invalid(): never {
  refuse(errors.absence_policy_invalid);
}

export async function loadAbsencePolicy(corpus: OperationCorpus, checked: CheckedOperations) {
  const { read_model, read_shortcut, item_connections } = checked.operations;
  const rules = new Map<string, { readonly status: number; readonly code: string }>();
  for (const operation of [read_model.workspace, read_shortcut.workspace, item_connections.workspace]) {
    const { id } = operation;
    const identity = checked.identities.get(id);
    const contract = checked.resolved.get(id)?.contract;
    const entry = corpus.catalog.entry(id);
    if (!identity || !contract || rules.has(id) || entry.retired || entry.id !== id ||
        entry.contract_sha256 !== identity.operation_sha256 || entry.provider !== identity.plane ||
        contract.plane !== entry.plane || contract.spotultraId !== identity.id || contract.method !== shared.http.methods.get ||
        contract.operation !== operation.name || contract.path !== operation.path) invalid();
    const declarations = contract.absentResponses;
    const rule = declarations?.[0];
    const code = rule?.errorCodes[0];
    if (declarations?.length !== 1 || !rule || !contractsConfig.grammar.absent_lifecycle.statuses.includes(rule.status) ||
        rule.errorCodes.length !== 1 || !word(code)) invalid();
    rules.set(id, { status: rule.status, code });
  }
  function matches(id: string, status: unknown, code: unknown): boolean {
    const rule = rules.get(id);
    return (id === read_model.workspace.id || id === read_shortcut.workspace.id) &&
      rule !== undefined && status === rule.status && code === rule.code;
  }
  return Object.freeze({ matches });
}

export type AbsencePolicy = Awaited<ReturnType<typeof loadAbsencePolicy>>;
