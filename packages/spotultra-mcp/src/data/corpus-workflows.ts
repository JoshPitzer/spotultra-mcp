import { join } from "node:path";
import { CorpusRefusal } from "./corpus-errors.js";
import { createCorpusInspection } from "./corpus-inspection.js";
import { createCorpusInstallation } from "./corpus-installation.js";
import { createCorpusMaintenance } from "./corpus-maintenance.js";
import { createCorpusRetrieval } from "./corpus-retrieval.js";
import type { CorpusOutcome, CorpusPackage, CorpusRecords, CorpusSetupInput, CorpusValues as Values } from "./corpus-types.js";
import { isDirectory as present } from "./directory.js";

export function createCorpusWorkflows(source: CorpusPackage, records: CorpusRecords) {
  const retrieval = createCorpusRetrieval(source);
  const install = createCorpusInstallation(retrieval, records);
  const maintenance = createCorpusMaintenance(retrieval, records);
  const { status, version, available } = createCorpusInspection(records);

  async function setupCorpus(input: CorpusSetupInput, base: Values): Promise<CorpusOutcome> {
    const { settings, inspector, version: requested } = input;
    const target = join(input.data_root, input.directory);
    if (!await present(target)) return { path: target, result: await install({ settings, inspector, requested: requested ?? settings.default_version }, target, base) };
    if (input.update) return { path: target, result: await maintenance.updateInstalled({ settings, inspector, ...(requested === undefined ? {} : { requested }) }, target, base) };
    const inspection = await inspector.inspect(target);
    if (!inspection.valid) throw new CorpusRefusal("existing_invalid", { ...base, reason: inspection.problem ?? "" });
    return { result: { kind: "left_alone", path: target } };
  }

  return { check: maintenance.check, update: maintenance.update, setup: setupCorpus, status, version, available };
}
