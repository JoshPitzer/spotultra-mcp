import { corpusRequestInputs, shared, type LoadedOperationContract, type OperationCorpus } from "@spotultra/server-core";
import { errors, refuse } from "../shared/errors.js";
import type { CheckedOperations } from "./bindings.js";

function invalid(): never {
  refuse(errors.item_diagnostics_invalid);
}

export async function loadItemDiagnostics({ catalog }: OperationCorpus, checked: CheckedOperations) {
  const { operations, identities, resolved } = checked;
  const rules = new Map<string, NonNullable<LoadedOperationContract["notFoundDiagnostic"]>>();
  function register(id: string, contract: LoadedOperationContract, expected: string) {
    const entry = catalog.entry(id);
    if (entry.retired || entry.id !== id || entry.plane !== contract.plane || entry.reference_id !== contract.spotultraId ||
        entry.operation !== contract.operation || entry.path !== contract.path || contract.method !== shared.http.methods.get ||
        rules.has(id) || contract.notFoundDiagnostic?.kind !== expected) invalid();
    rules.set(id, contract.notFoundDiagnostic);
  }

  function registerBound(id: string, expected: string) {
    const contract = resolved.get(id)?.contract;
    if (!contract || identities.get(id)?.operation_sha256 !== catalog.entry(id).contract_sha256) invalid();
    register(id, contract, expected);
  }

  for (const columns of [
    operations.read_model, operations.read_report, operations.data_sources, operations.read_schedule,
    operations.read_directquery_schedule, operations.refresh_history,
  ]) {
    if (!columns.personal) invalid();
    registerBound(columns.workspace.id, errors.item_not_found.code);
    registerBound(columns.personal.id, errors.item_not_found.code);
  }
  for (const columns of [operations.job_instances, operations.job_instance, operations.item_connections, operations.read_shortcut]) {
    registerBound(columns.workspace.id, errors.item_not_found.code);
  }
  registerBound(operations.read_file.workspace.id, errors.path_not_found.code);

  for (const start of [operations.start_refresh.workspace, operations.start_refresh.personal]) {
    if (!start) invalid();
    const parent = resolved.get(start.id)?.contract;
    const read = parent?.recovery?.read;
    const provider = identities.get(start.id)?.plane;
    if (!parent || !read || !provider || read.plane !== parent.plane) invalid();
    const id = provider + shared.paths.separator + read.spotultraId;
    const detail = await corpusRequestInputs(catalog, catalog.entry(id));
    if (detail.contract.plane !== read.plane || detail.contract.host !== parent.host ||
        !detail.contract.path.startsWith(parent.path + shared.paths.separator)) invalid();
    register(id, detail.contract, errors.item_not_found.code);
  }

  function classify(id: string, status: unknown, code: unknown) {
    const rule = rules.get(id);
    return rule !== undefined && rule.status === status && typeof code === "string" && rule.errorCodes.includes(code) ? rule.kind : undefined;
  }
  return Object.freeze({ classify });
}
