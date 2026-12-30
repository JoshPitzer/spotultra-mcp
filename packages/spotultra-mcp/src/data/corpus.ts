import { join } from "node:path";
import type { JsonObject } from "@spotultra/gateway-core";
import type { ApplicationConfiguration, CorpusSettings } from "../configuration/types.js";
import { createNpmCorpusPackage } from "./corpus-npm.js";
import { corpusMaintenanceValues, corpusSetupValues, formatCorpusFailure, formatCorpusOutcome, formatCorpusStatus } from "./corpus-presentation.js";
import { corpusRecords } from "./corpus-record.js";
import { createCorpusWorkflows } from "./corpus-workflows.js";
import type { CorpusInspector, CorpusMaintenanceInput, CorpusSetupInput } from "./corpus-types.js";

export type { CorpusInspector } from "./corpus-types.js";
export { corpusInstallStep, corpusSourceLabel } from "./corpus-presentation.js";

function corpusWorkflows(settings: CorpusSettings) {
  return createCorpusWorkflows(createNpmCorpusPackage(settings), corpusRecords);
}

export async function checkCorpus(input: CorpusMaintenanceInput): Promise<JsonObject> {
  const settings = input.configuration.settings.corpus;
  const base = corpusMaintenanceValues(input.configuration, input.program);
  const workflows = corpusWorkflows(settings);
  try { return formatCorpusOutcome(settings, await workflows.check(input, base), base, input.configuration); }
  catch (error) { return formatCorpusFailure(settings, error, base, input.configuration.corpus_root ?? ""); }
}

export async function updateCorpus(input: CorpusMaintenanceInput): Promise<JsonObject> {
  const settings = input.configuration.settings.corpus;
  const base = corpusMaintenanceValues(input.configuration, input.program);
  const workflows = corpusWorkflows(settings);
  try { return formatCorpusOutcome(settings, await workflows.update(input, base), base, input.configuration); }
  catch (error) { return formatCorpusFailure(settings, error, base, input.configuration.corpus_root ?? ""); }
}

export async function setupCorpus(input: CorpusSetupInput): Promise<JsonObject> {
  const target = join(input.data_root, input.directory);
  const base = corpusSetupValues(input, target);
  const workflows = corpusWorkflows(input.settings);
  try { return formatCorpusOutcome(input.settings, await workflows.setup(input, base), base); }
  catch (error) { return formatCorpusFailure(input.settings, error, base, target); }
}

export async function corpusVersion(configuration: ApplicationConfiguration): Promise<string | null> {
  return corpusWorkflows(configuration.settings.corpus).version(configuration);
}

export async function corpusAvailable(configuration: ApplicationConfiguration): Promise<boolean> {
  return corpusWorkflows(configuration.settings.corpus).available(configuration);
}

export async function corpusStatus(configuration: ApplicationConfiguration, inspector: CorpusInspector, program: string): Promise<JsonObject> {
  const workflows = corpusWorkflows(configuration.settings.corpus);
  return formatCorpusStatus(configuration, program, await workflows.status(configuration, inspector));
}
