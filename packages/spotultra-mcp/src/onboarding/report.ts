import type { Authentication } from "@spotultra/authentication";
import type { JsonObject } from "@spotultra/gateway-core";
import { fill } from "../configuration/text.js";
import type { ApplicationConfiguration, OnboardingStep } from "../configuration/types.js";
import { dataLocationState, type DataLocationState } from "../data/status.js";
import { dataStatus } from "../presentation/data-status.js";
import { corpusStatus, type CorpusInspector } from "../data/corpus.js";
import { longPathRisk, windowsLongPaths } from "../data/long-paths.js";
import { localSystem } from "../data/system.js";
import { findSyncFolder } from "../data/sync-notice.js";
import { authDependencies } from "./auth-dependencies.js";
import { programFor } from "../instructions/pages.js";
import { syncFolderWarning } from "../presentation/sync-notice.js";
import { longPathWarning } from "../presentation/long-paths.js";
import { serverEntry } from "./registration.js";
import { onboardingNotice } from "../presentation/onboarding-status.js";
import { onboardingPending, directoryLookup } from "./collector.js";
import type { AuthenticationReport, CorpusReport, DataReport, Install, OnboardingStatus, SignIn, StatusReport } from "../shared/status-report.js";

export function onboardingStatus(configuration: ApplicationConfiguration, pending: readonly OnboardingStep[]): OnboardingStatus & JsonObject {
  return {
    complete: pending.length === 0,
    pending: [...pending],
    actions: pending.map((step) => fill(configuration.settings.onboarding.actions[step], { program: programFor(configuration) })),
    next_step: onboardingNotice(configuration, pending),
  } satisfies OnboardingStatus;
}

async function dataReport(configuration: ApplicationConfiguration, location: DataLocationState): Promise<DataReport> {
  const data = dataStatus(configuration, location);
  if (location.data_root === undefined) return data;
  const notice = { data_root: location.data_root, program: programFor(configuration), flags: configuration.settings.cli.flags };
  const [finding, windows] = await Promise.all([findSyncFolder(notice), windowsLongPaths()]);
  const longPaths = longPathRisk(location.data_root, windows);
  const warnings = [...finding === undefined ? [] : [syncFolderWarning(finding, notice, localSystem.platform)], ...longPaths === undefined ? [] : [longPathWarning(longPaths, notice)]];
  return { ...data, ...(windows === undefined ? {} : { windows_long_paths: windows }), ...(warnings.length === 0 ? {} : { warnings }) };
}

export async function statusReport(configuration: ApplicationConfiguration, authentication: Authentication, inspector: CorpusInspector): Promise<StatusReport & JsonObject> {
  const location = await dataLocationState(configuration);
  const signIn = await authentication.status() as AuthenticationReport;
  const chosen = configuration.authentication;
  return {
    onboarding: onboardingStatus(configuration, onboardingPending(location, signIn)),
    install: {
      name: configuration.identity.name,
      version: configuration.identity.version,
      program: programFor(configuration),
      state_home: configuration.home,
      profile: configuration.profile_path,
      corpus_root: configuration.corpus_root ?? null,
      auth_dependencies: await authDependencies(configuration),
    } satisfies Install,
    server: serverEntry(configuration),
    sign_in: {
      mode: chosen.mode,
      ...(chosen.tenant_id === undefined ? {} : { tenant_id: chosen.tenant_id }),
      ...(chosen.client_id === undefined ? {} : { client_id: chosen.client_id }),
    } satisfies SignIn,
    data: await dataReport(configuration, location),
    corpus: await corpusStatus(configuration, inspector, programFor(configuration)) as CorpusReport,
    directory_lookup: directoryLookup(configuration, signIn),
    authentication: signIn,
  } satisfies StatusReport;
}
