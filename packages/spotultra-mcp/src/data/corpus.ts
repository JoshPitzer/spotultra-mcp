import { join } from "node:path";
import type { JsonObject } from "@spotultra/gateway-core";
import type { ApplicationConfiguration } from "../configuration/types.js";
import { createGitCorpusRepository } from "./corpus-git.js";
import { corpusMaintenanceValues, corpusSetupValues, formatCorpusFailure, formatCorpusOutcome, formatCorpusStatus } from "./corpus-presentation.js";
import { createCorpusWorkflows } from "./corpus-workflows.js";
import type { CorpusInspector, CorpusMaintenanceInput, CorpusSetupInput } from "./corpus-types.js";

export type { CorpusInspection, CorpusRevision, CorpusChange, CorpusInspector, CorpusMaintenanceInput, CorpusSetupInput } from "./corpus-types.js";
export { corpusInstallStep } from "./corpus-presentation.js";

export async function checkCorpus(input: CorpusMaintenanceInput): Promise<JsonObject> {
  const settings = input.configuration.settings.corpus;
  const base = corpusMaintenanceValues(input.configuration, input.program);
  const workflows = createCorpusWorkflows(createGitCorpusRepository(settings));
  try { return formatCorpusOutcome(settings, await workflows.check(input, base), base, input.configuration); }
  catch (error) { return formatCorpusFailure(settings, error, base, input.configuration.corpus_root ?? ""); }
}

export async function updateCorpus(input: CorpusMaintenanceInput): Promise<JsonObject> {
  const settings = input.configuration.settings.corpus;
  const base = corpusMaintenanceValues(input.configuration, input.program);
  const workflows = createCorpusWorkflows(createGitCorpusRepository(settings));
  try { return formatCorpusOutcome(settings, await workflows.update(input, base), base, input.configuration); }
  catch (error) { return formatCorpusFailure(settings, error, base, input.configuration.corpus_root ?? ""); }
}

export async function setupCorpus(input: CorpusSetupInput): Promise<JsonObject> {
  const target = join(input.data_root, input.directory);
  const base = corpusSetupValues(input, target);
  const workflows = createCorpusWorkflows(createGitCorpusRepository(input.settings));
  try { return formatCorpusOutcome(input.settings, await workflows.setup(input, base), base); }
  catch (error) { return formatCorpusFailure(input.settings, error, base, target); }
}

export async function corpusCommit(configuration: ApplicationConfiguration): Promise<string | null> {
  return createCorpusWorkflows(createGitCorpusRepository(configuration.settings.corpus)).commit(configuration);
}

export async function corpusAvailable(configuration: ApplicationConfiguration): Promise<boolean> {
  return createCorpusWorkflows(createGitCorpusRepository(configuration.settings.corpus)).available(configuration);
}

export async function corpusStatus(configuration: ApplicationConfiguration, inspector: CorpusInspector, program: string): Promise<JsonObject> {
  const workflows = createCorpusWorkflows(createGitCorpusRepository(configuration.settings.corpus));
  return formatCorpusStatus(configuration, program, await workflows.status(configuration, inspector));
}
