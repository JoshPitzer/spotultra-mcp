import { randomBytes } from "node:crypto";
import { rm, stat } from "node:fs/promises";
import { join } from "node:path";
import type { JsonObject } from "@spotultra/gateway-core";
import type { ApplicationConfiguration, CorpusSettings } from "../configuration/types.js";
import { dataConfig } from "./config.js";
import { CorpusRefusal, CorpusRetrievalFailure, GitFailure, GitUnavailable, filesystemFailure } from "./corpus-errors.js";
import { promoteCorpus } from "./corpus-promote.js";
import type { CorpusInspector, CorpusMaintenanceInput, CorpusManaged, CorpusOutcome, CorpusRef, CorpusRepository, CorpusResult, CorpusRevision, CorpusSetupInput, CorpusStatusSnapshot, CorpusValues as Values } from "./corpus-types.js";

const corpusCodes = dataConfig.corpus;
class ContentUnreadable extends Error {}

async function present(path: string): Promise<boolean> {
  return stat(path).then((status) => status.isDirectory(), () => false);
}

export function createCorpusWorkflows(repositoryAccess: CorpusRepository) {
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

  async function checkout(inspector: CorpusInspector, directory: string, commit: string): Promise<void> {
    await repositoryAccess.checkout(directory, commit);
    let paths: readonly string[];
    try { paths = await inspector.content(directory); }
    catch (error) { throw new ContentUnreadable(error instanceof Error ? error.message : String(error)); }
    await repositoryAccess.sparse(directory, paths);
  }

  async function usable(inspector: CorpusInspector, directory: string, commit: string): Promise<string | undefined> {
    try { await checkout(inspector, directory, commit); }
    catch (error) {
      if (error instanceof ContentUnreadable) return error.message;
      throw error;
    }
    const inspection = await inspector.inspect(directory);
    return inspection.valid ? undefined : inspection.problem ?? "";
  }

  async function install(input: CorpusSetupInput, target: string, repository: string, base: Values): Promise<CorpusResult> {
    const { settings, inspector } = input;
    const values = { ...base, repository };
    const staging = join(input.data_root, settings.staging_prefix + randomBytes(settings.staging_bytes).toString(settings.staging_encoding as BufferEncoding));
    const paths = { staging_path: staging, target_path: target };
    let stage = corpusCodes.stages.clone;
    let result: CorpusResult | undefined;
    let primary: unknown;
    try {
      try { await repositoryAccess.clone(repository, staging); }
      catch (error) { throw retrieval("retrieve_failed", values, error); }
      if (!await repositoryAccess.hasRefs(staging)) throw new CorpusRefusal("empty", values);
      stage = corpusCodes.stages.validate;
      await repositoryAccess.sparse(staging, [inspector.index_file]);
      const { label, commit } = await resolveRef(staging, values, input.ref);
      const revision = await inspector.revision(repositoryAccess.readerAt(staging, commit));
      const problem = await usable(inspector, staging, commit);
      if (problem !== undefined) throw new CorpusRefusal("invalid", { ...values, commit, reason: problem });
      await repositoryAccess.storeRef(staging, label);
      await repositoryAccess.recordCheck(staging);
      stage = corpusCodes.stages.promote;
      await promoteCorpus(staging, target);
      result = {
        kind: "installed", repository, ref: label, commit, operations: revision.operations.length,
      };
    } catch (error) {
      primary = filesystemFailure(error, stage, paths) ?? error;
    }
    try { await rm(staging, { recursive: true, force: true }); }
    catch (error) {
      const cleanup = filesystemFailure(error, corpusCodes.stages.cleanup, paths);
      if (primary === undefined) primary = cleanup ?? error;
      else if (primary instanceof CorpusRefusal && cleanup !== undefined) {
        primary = primary.withDetails({ ...primary.details, cleanup_error: cleanup.details });
      }
    }
    if (primary !== undefined) throw primary;
    return result!;
  }

  async function resolveRef(directory: string, values: Values, ref: string | undefined): Promise<CorpusRef> {
    const resolved = await repositoryAccess.resolveRef(directory, ref);
    if (!resolved.found) throw new CorpusRefusal("ref_unknown", { ...values, ref: resolved.label });
    return resolved.reference;
  }

  async function managed(target: string, base: Values, explicit?: string): Promise<CorpusManaged> {
    const result = await repositoryAccess.managed(target, explicit);
    if (result.kind === "not_repository") throw new CorpusRefusal("not_repository", base);
    if (result.kind === "foreign_origin") throw new CorpusRefusal("foreign_origin", { ...base, repository: result.repository, origin: result.origin });
    return result.state;
  }

  function retrieval(code: "retrieve_failed" | "fetch_failed" | "check_failed", values: Values, error: unknown): CorpusRetrievalFailure {
    if (error instanceof GitUnavailable || !(error instanceof GitFailure)) throw error;
    return new CorpusRetrievalFailure(code, values, error);
  }

  function blockedRefusal(settings: CorpusSettings, state: CorpusManaged, values: Values): CorpusRefusal {
    if (state.blocked === corpusCodes.blocked.local_changes) {
      const files = state.changes.slice(0, settings.max_listed_changes);
      return new CorpusRefusal("local_changes", values, { files, changed: state.changes.length });
    }
    return new CorpusRefusal("local_commits", values);
  }

  async function fetched(target: string, repository: string, values: Values, code: "fetch_failed" | "check_failed", ref: string | undefined): Promise<{ readonly label: string; readonly commit: string }> {
    try { await repositoryAccess.fetch(target, repository); }
    catch (error) { throw retrieval(code, values, error); }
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
    const { label, commit } = await fetched(target, repository, values, "fetch_failed", input.ref);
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
    const { label, commit } = await fetched(target, state.repository, values, "check_failed", undefined);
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

  async function setupCorpus(input: CorpusSetupInput, base: Values): Promise<CorpusOutcome> {
    const target = join(input.data_root, input.directory);
    if (repositoryAccess.unsafe(input.repository) || repositoryAccess.unsafe(input.ref)) throw new CorpusRefusal("ref_unknown", { ...base, repository: input.repository ?? "", ref: input.ref ?? "" });
    if (await present(target)) {
      if (!input.update) {
        const inspection = await input.inspector.inspect(target);
        if (!inspection.valid) throw new CorpusRefusal("existing_invalid", { ...base, reason: inspection.problem ?? "" });
        return { result: { kind: "left_alone", path: target } };
      }
      return { path: target, result: await update(input, target, base) };
    }
    if (input.repository === undefined) return { result: { kind: "not_configured", path: target } };
    return { path: target, result: await install(input, target, input.repository, base) };
  }

  async function status(configuration: ApplicationConfiguration, inspector: CorpusInspector): Promise<CorpusStatusSnapshot> {
    const root = configuration.corpus_root;
    if (root === undefined || !await present(root)) return { present: false };
    const inspection = await inspector.inspect(root);
    const repository = configuration.corpus_source === "installed" ? await repositoryAccess.installedDetails(root) : { kind: "unmanaged" as const };
    return { present: true, inspection, repository };
  }

  async function commit(configuration: ApplicationConfiguration): Promise<string | null> {
    if (configuration.corpus_root === undefined || configuration.corpus_source !== "installed" || !await present(configuration.corpus_root)) return null;
    return repositoryAccess.commit(configuration.corpus_root).catch(() => null);
  }

  async function available(configuration: ApplicationConfiguration): Promise<boolean> {
    return configuration.corpus_root !== undefined && present(configuration.corpus_root);
  }

  return { check: checkCorpus, update: updateCorpus, setup: setupCorpus, status, commit, available };
}
