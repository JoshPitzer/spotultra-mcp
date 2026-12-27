import { join } from "node:path";
import type { JsonObject } from "@spotultra/gateway-core";
import type { CorpusSettings } from "../configuration/types.js";
import { dataConfig } from "./config.js";
import { CorpusRefusal } from "./corpus-errors.js";
import { changedFiles, corpusFiles } from "./corpus-files.js";
import { replaceCorpus } from "./corpus-promote.js";
import { withStaging } from "./corpus-staging.js";
import type { CorpusFiles, CorpusInspector, CorpusInstallRecord, CorpusMaintenanceInput, CorpusOutcome, CorpusRecords, CorpusResult, CorpusRetrieval, CorpusRetrievalCode, CorpusValues as Values } from "./corpus-types.js";
import { isDirectory as present } from "./directory.js";

const { files, stages } = dataConfig.corpus;

interface CorpusUpdateInput {
  readonly settings: CorpusSettings;
  readonly inspector: CorpusInspector;
  readonly requested?: string;
}

interface InstalledCorpus {
  readonly record: CorpusInstallRecord;
  readonly version: string;
  readonly edited: readonly string[];
}

export function createCorpusMaintenance(retrieval: CorpusRetrieval, records: CorpusRecords) {
  async function changesBetween(settings: CorpusSettings, inspector: CorpusInspector, installed: string, content: string, before: CorpusFiles, after: CorpusFiles): Promise<JsonObject> {
    const [was, now] = await Promise.all([inspector.revision(installed), inspector.revision(content)]);
    const change = inspector.change(was, now, changedFiles(before, after));
    const limit = settings.max_listed_changes;
    return {
      operations_before: was.operations.length, operations_after: now.operations.length,
      added: change.added.length, removed: change.removed.length, changed: change.changed.length, retired: change.retired.length,
      examples: { added: change.added.slice(0, limit), removed: change.removed.slice(0, limit), changed: change.changed.slice(0, limit), retired: change.retired.slice(0, limit) },
    };
  }

  async function installedCorpus(target: string, base: Values): Promise<InstalledCorpus> {
    const [record, version] = await Promise.all([records.read(target), records.version(target)]);
    if (record === undefined || version === undefined) throw new CorpusRefusal("not_installed_by_setup", base);
    return { record, version, edited: changedFiles(record.files, await corpusFiles(target)) };
  }

  async function newest(settings: CorpusSettings, target: string, installed: InstalledCorpus, code: CorpusRetrievalCode, values: Values, requested: string): Promise<{ readonly version: string; readonly record: CorpusInstallRecord }> {
    const version = await retrieval.resolve(settings, code, values, requested);
    const record = { ...installed.record, requested, checked: new Date().toISOString(), available: version };
    await records.write(target, record);
    return { version, record };
  }

  async function update({ settings, inspector, requested }: CorpusUpdateInput, target: string, base: Values): Promise<CorpusResult> {
    const installed = await installedCorpus(target, base);
    const previous = installed.version;
    const values = { ...base, version: previous };
    if (installed.edited.length > 0) throw new CorpusRefusal("local_changes", values, { files: installed.edited.slice(0, settings.max_listed_changes), changed: installed.edited.length });
    const { version, record } = await newest(settings, target, installed, "fetch_failed", values, requested ?? installed.record.requested);
    if (version === previous) return { kind: "current", version };
    return withStaging(settings, target, async (staging) => {
      const content = await retrieval.download(settings, "fetch_failed", values, version, staging.path);
      staging.enter(stages.validate);
      const inspection = await inspector.inspect(content);
      if (!inspection.valid) throw new CorpusRefusal("update_invalid", { ...values, version, previous, reason: inspection.problem ?? "" });
      const contents = await corpusFiles(content);
      const changes = await changesBetween(settings, inspector, target, content, record.files, contents);
      await records.write(content, { ...record, files: contents });
      staging.enter(stages.promote);
      await replaceCorpus(content, target, join(staging.path, files.replaced_directory));
      return { kind: "updated", version, previous, changes };
    });
  }

  async function installedTarget({ configuration }: CorpusMaintenanceInput): Promise<{ readonly target: string } | { readonly outcome: CorpusOutcome }> {
    const { corpus_root: target, corpus_source: source } = configuration;
    if (target === undefined || source === undefined) return { outcome: { result: { kind: "not_installed", path: null } } };
    if (source !== "installed") return { outcome: { result: { kind: "not_managed", path: target, source } } };
    if (!await present(target)) return { outcome: { result: { kind: "not_installed", path: target } } };
    return { target };
  }

  async function checkCorpus(input: CorpusMaintenanceInput, base: Values): Promise<CorpusOutcome> {
    const { configuration: { settings: { corpus: settings } }, inspector } = input;
    const found = await installedTarget(input);
    if ("outcome" in found) return found.outcome;
    const { target } = found;
    const installed = await installedCorpus(target, base);
    const values = { ...base, version: installed.version };
    const { version, record } = await newest(settings, target, installed, "check_failed", values, installed.record.requested);
    const common = { path: target, installed: installed.version, available: version };
    if (version === installed.version) return { result: { kind: "up_to_date", ...common } };
    return withStaging(settings, target, async (staging) => {
      const content = await retrieval.download(settings, "check_failed", values, version, staging.path);
      const changes = await changesBetween(settings, inspector, target, content, record.files, await corpusFiles(content));
      return { result: { kind: "update_available", applicable: installed.edited.length === 0, ...common, changes } };
    });
  }

  async function updateCorpus(input: CorpusMaintenanceInput, base: Values): Promise<CorpusOutcome> {
    const found = await installedTarget(input);
    if ("outcome" in found) return found.outcome;
    const { target } = found;
    return { path: target, result: await update({ settings: input.configuration.settings.corpus, inspector: input.inspector }, target, base) };
  }

  return { check: checkCorpus, update: updateCorpus, updateInstalled: update };
}
