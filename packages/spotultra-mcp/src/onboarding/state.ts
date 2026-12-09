import type { Authentication } from "@spotultra/authentication";
import type { JsonObject } from "@spotultra/gateway-core";
import { fill } from "../configuration/text.js";
import type { ApplicationConfiguration, OnboardingStep } from "../configuration/types.js";
import { dataLocationState, type DataLocationState } from "../data/status.js";
import { dataStatus } from "../presentation/data-status.js";
import { corpusStatus, type CorpusInspector } from "../data/corpus.js";
import { longPathRisk, windowsLongPaths } from "../data/long-paths.js";
import { findSyncFolder } from "../data/sync-notice.js";
import { authDependencies } from "./auth-dependencies.js";
import { programFor } from "../instructions/pages.js";
import { syncFolderWarning } from "../presentation/sync-notice.js";
import { longPathWarning } from "../presentation/long-paths.js";
import { dataConfig } from "../data/config.js";
import { onboardingConfig } from "./config.js";
import { lookupScopes, permissionName } from "../credentials/policy.js";
import { serverEntry } from "./registration.js";
import { onboardingNotice } from "../presentation/onboarding-status.js";

export { serverRegistration, serverEntry, type ServerEntry } from "./registration.js";
export { onboardingNotice, operationalStatus } from "../presentation/onboarding-status.js";
export { lookupScopes, permissionName } from "../credentials/policy.js";

const steps = onboardingConfig.steps;

export function onboardingPending(location: DataLocationState, signIn: JsonObject): readonly OnboardingStep[] {
  const pending: OnboardingStep[] = [];
  if (location.state !== dataConfig.status.states.ready) pending.push(steps.data as OnboardingStep);
  if (signIn.configured !== true) pending.push(steps.sign_in as OnboardingStep);
  else if (signIn.account_selected !== true) pending.push(steps.account as OnboardingStep);
  return pending;
}

interface OnboardingStatus {
  readonly complete: boolean;
  readonly pending: readonly OnboardingStep[];
  readonly actions: readonly string[];
  readonly next_step: string;
}

export function onboardingStatus(configuration: ApplicationConfiguration, pending: readonly OnboardingStep[]): JsonObject {
  return {
    complete: pending.length === 0,
    pending: [...pending],
    actions: pending.map((step) => fill(configuration.settings.onboarding.actions[step], { program: programFor(configuration) })),
    next_step: onboardingNotice(configuration, pending),
  } satisfies OnboardingStatus;
}

interface DirectoryLookup {
  readonly enabled: boolean;
  readonly kinds: Readonly<Record<string, boolean>>;
  readonly chosen: readonly string[];
  readonly message: string;
}

export function directoryLookup(configuration: ApplicationConfiguration, signIn: JsonObject): JsonObject {
  const settings = configuration.settings.directory_lookup;
  const program = programFor(configuration);
  const chosen = [...configuration.authentication.directory_lookup ?? []];
  const recorded = (signIn.optional_resources as Record<string, readonly string[]> | undefined)?.[settings.resource];
  const held = new Set(lookupScopes(configuration, recorded).map((scope) => permissionName(configuration, scope)));
  const kinds = Object.fromEntries(Object.entries(configuration.lookup_kinds).map(([kind, scopes]) => [kind, chosen.includes(kind) && scopes.every((scope) => held.has(scope.toLowerCase()))]));
  const enabled = Object.keys(kinds).filter((kind) => kinds[kind]);
  const shown = (names: readonly string[]): string => names.length ? names.join(settings.shown_separator) : settings.messages.nothing_granted;
  const message = configuration.authentication.mode !== onboardingConfig.lookup_mode ? settings.messages.mode_unsupported
    : chosen.length === 0 ? fill(settings.messages.not_chosen, { program })
      : enabled.length === chosen.length ? fill(settings.messages.enabled, { enabled: shown(enabled) })
        : fill(settings.messages.not_granted, { chosen: shown(chosen), enabled: shown(enabled), program });
  return { enabled: enabled.length > 0, kinds, chosen, message } satisfies DirectoryLookup;
}

interface Install {
  readonly name: string;
  readonly version: string;
  readonly program: string;
  readonly state_home: string;
  readonly profile: string;
  readonly corpus_root: string | null;
  readonly auth_dependencies: JsonObject;
}

interface SignIn {
  readonly mode: string;
  readonly tenant_id?: string;
  readonly client_id?: string;
}

interface StatusReport {
  readonly onboarding: JsonObject;
  readonly install: Install;
  readonly server: JsonObject;
  readonly sign_in: SignIn;
  readonly data: JsonObject;
  readonly corpus: JsonObject;
  readonly directory_lookup: JsonObject;
  readonly authentication: JsonObject;
}

async function dataReport(configuration: ApplicationConfiguration, location: DataLocationState): Promise<JsonObject> {
  const data = dataStatus(configuration, location);
  if (location.data_root === undefined) return data;
  const notice = { data_root: location.data_root, program: programFor(configuration), flags: configuration.settings.cli.flags };
  const [finding, windows] = await Promise.all([findSyncFolder(notice), windowsLongPaths()]);
  const longPaths = longPathRisk(location.data_root, windows);
  const warnings = [...finding === undefined ? [] : [syncFolderWarning(finding, notice)], ...longPaths === undefined ? [] : [longPathWarning(longPaths, notice)]];
  return { ...data, ...(windows === undefined ? {} : { windows_long_paths: windows }), ...(warnings.length === 0 ? {} : { warnings }) };
}

export async function statusReport(configuration: ApplicationConfiguration, authentication: Authentication, inspector: CorpusInspector): Promise<JsonObject> {
  const location = await dataLocationState(configuration);
  const signIn = await authentication.status();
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
    corpus: await corpusStatus(configuration, inspector, programFor(configuration)),
    directory_lookup: directoryLookup(configuration, signIn),
    authentication: signIn,
  } satisfies StatusReport;
}
