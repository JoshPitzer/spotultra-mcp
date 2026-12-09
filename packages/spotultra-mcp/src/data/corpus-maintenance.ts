import type { JsonObject } from "@spotultra/gateway-core";
import type { CorpusSettings } from "../configuration/types.js";
import { dataConfig } from "./config.js";
import { CorpusRefusal } from "./corpus-errors.js";
import type { CorpusInspector, CorpusMaintenanceInput, CorpusManaged, CorpusOutcome, CorpusRepository, CorpusResult, CorpusRevision, CorpusSetupInput, CorpusValues as Values } from "./corpus-types.js";
import type { CorpusWorkflowAccess } from "./corpus-workflow-access.js";
import { isDirectory as present } from "./directory.js";

const corpusCodes = dataConfig.corpus;

export function createCorpusMaintenance(repositoryAccess: CorpusRepository, access: CorpusWorkflowAccess) {
  const { checkout, resolveRef, retrieval, usable } = access;

  async function changeBetween(settings: CorpusSettings, inspector: CorpusInspector, directory: string, previous: string, after: CorpusRevision, commit: string): Promise<JsonObject> {
    const before = await inspector.revision(repositoryAccess.readerAt(directory, previous));
    const paths = await repositoryAccess.changedPaths(directory, previous, commit);
    const change = inspector.change(before, after, paths);
    const limit = settings.max_listed_changes;
    return {
      operations_before: before.operations.length, operations_after: after.operations.length,
      added: change.added.length, removed: change.removed.length, changed: change.changed.length, retired: change.retired.length,
      examples: { added: change.added.slice(0, limit), removed: change.removed.slice(0, limit), changed: change.changed.slice(0, limit), retired: change.retired.slice(0, limit) },
    };
  }

  async function managed(target: string, base: Values, explicit?: string): Promise<CorpusManaged> {
    const result = await repositoryAccess.managed(target, explicit);
    if (result.kind === "not_repository") throw new CorpusRefusal("not_repository", base);
    if (result.kind === "foreign_origin") throw new CorpusRefusal("foreign_origin", { ...base, repository: result.repository, origin: result.origin });
    return result.state;
  }

  function blockedRefusal(settings: CorpusSettings, state: CorpusManaged, values: Values): CorpusRefusal {
    if (state.blocked === corpusCodes.blocked.local_changes) {
      const files = state.changes.slice(0, settings.max_listed_changes);
      return new CorpusRefusal("local_changes", values, { files, changed: state.changes.length });
    }
    return new CorpusRefusal("local_commits", values);
  }

  async function fetched(settings: CorpusSettings, target: string, repository: string, values: Values, code: "fetch_failed" | "check_failed", ref: string | undefined): Promise<{ readonly label: string; readonly commit: string }> {
    try { await repositoryAccess.fetch(target, repository); }
    catch (error) { throw retrieval(code, values, error, settings); }
    await repositoryAccess.recordCheck(target);
    const stored = await repositoryAccess.storedRef(target);
    return resolveRef(target, values, ref ?? (stored || undefined));
  }

  async function update(input: CorpusSetupInput, target: string, base: Values): Promise<CorpusResult> {
    const { settings, inspector } = input;
    const state = await managed(target, base, input.repository_explicit ? input.repository : undefined);
    const values = { ...base, repository: state.repository, commit: state.previous };
    if (state.blocked !== undefined) throw blockedRefusal(settings, state, values);
    const { previous, repository } = state;
    const { label, commit } = await fetched(settings, target, repository, values, "fetch_failed", input.ref);
    if (commit === previous) {
      await repositoryAccess.storeRef(target, label);
      return { kind: "current", repository, ref: label, commit };
    }
    const after = await inspector.revision(repositoryAccess.readerAt(target, commit));
    const changes = await changeBetween(settings, inspector, target, previous, after, commit);
    const problem = await usable(inspector, target, commit);
    if (problem !== undefined) {
      await checkout(inspector, target, previous);
      throw new CorpusRefusal("update_invalid", { ...values, commit, previous, reason: problem });
    }
    await repositoryAccess.storeRef(target, label);
    return {
      kind: "updated", repository, ref: label, commit, previous, changes,
    };
  }

  function installedTarget(input: CorpusMaintenanceInput): { readonly target?: string; readonly outcome?: CorpusOutcome } {
    const { configuration } = input;
    const target = configuration.corpus_root;
    if (target === undefined || configuration.corpus_source === undefined) return { outcome: { result: { kind: "not_installed", path: null } } };
    if (configuration.corpus_source !== "installed") return { outcome: { result: { kind: "not_managed", path: target, source: configuration.corpus_source } } };
    return { target };
  }

  async function checkCorpus(input: CorpusMaintenanceInput, base: Values): Promise<CorpusOutcome> {
    const settings = input.configuration.settings.corpus;
    const { target, outcome } = installedTarget(input);
    if (target === undefined) return outcome!;
    if (!await present(target)) return { result: { kind: "not_installed", path: target } };
    const state = await managed(target, base);
    const values = { ...base, repository: state.repository, previous: state.previous };
    const { label, commit } = await fetched(settings, target, state.repository, values, "check_failed", undefined);
    const common = { path: target, repository: state.repository, ref: label, installed: state.previous, available: commit };
    if (commit === state.previous) return { result: { kind: "up_to_date", ...common } };
    const after = await input.inspector.revision(repositoryAccess.readerAt(target, commit));
    const changes = await changeBetween(settings, input.inspector, target, state.previous, after, commit);
    if (state.blocked !== undefined) {
      return { result: { kind: "update_available", blocked: state.blocked, ...common, changes } };
    }
    return { result: { kind: "update_available", ...common, changes } };
  }

  async function updateCorpus(input: CorpusMaintenanceInput, base: Values): Promise<CorpusOutcome> {
    const settings = input.configuration.settings.corpus;
    const { target, outcome } = installedTarget(input);
    if (target === undefined) return outcome!;
    if (!await present(target)) return { result: { kind: "not_installed", path: target } };
    return { path: target, result: await update({
      data_root: input.configuration.data_home ?? "", directory: "", repository_explicit: false, update: true,
      program: input.program, settings, inspector: input.inspector,
    }, target, base) };
  }

  return { check: checkCorpus, update: updateCorpus, updateCheckout: update };
}
