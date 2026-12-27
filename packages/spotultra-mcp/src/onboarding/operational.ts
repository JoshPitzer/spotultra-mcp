import type { Authentication } from "@spotultra/authentication";
import type { JsonObject } from "@spotultra/gateway-core";
import type { ApplicationConfiguration } from "../configuration/types.js";
import type { CorpusInspector } from "../data/corpus.js";
import { operationalStatus } from "../presentation/onboarding-status.js";
import { statusReport } from "./report.js";

interface OperationalStatusOptions {
  readonly initial: { readonly configuration: ApplicationConfiguration; readonly authentication: JsonObject };
  readonly reload: () => Promise<ApplicationConfiguration>;
  readonly authenticate: (configuration: ApplicationConfiguration) => Authentication;
  readonly corpus: {
    readonly available: (configuration: ApplicationConfiguration) => Promise<boolean>;
    readonly version: (configuration: ApplicationConfiguration) => Promise<string | null>;
    readonly inspector: CorpusInspector;
  };
}

export async function createOperationalStatus(options: OperationalStatusOptions): Promise<() => Promise<JsonObject>> {
  async function restartKey(configuration: ApplicationConfiguration, signIn: JsonObject): Promise<string> {
    return JSON.stringify([configuration.authentication, configuration.data_home ?? null, configuration.corpus_root ?? null, await options.corpus.available(configuration), await options.corpus.version(configuration), signIn.account_selected ?? null, signIn.account ?? null]);
  }

  const startedWith = await restartKey(options.initial.configuration, options.initial.authentication);
  return async (): Promise<JsonObject> => {
    const current = await options.reload();
    const report = await statusReport(current, options.authenticate(current), options.corpus.inspector);
    const changed = await restartKey(current, report.authentication) !== startedWith;
    return operationalStatus(current, report, changed);
  };
}
