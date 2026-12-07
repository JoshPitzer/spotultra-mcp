import type { Authentication } from "@spotultra/authentication";
import type { JsonObject, JsonValue } from "@spotultra/gateway-core";
import { fill } from "../configuration/text.js";
import type { ApplicationConfiguration, OnboardingStep } from "../configuration/types.js";
import { dataLocationState, dataStatus, type DataLocationState } from "../data/status.js";
import { corpusStatus, type CorpusInspector } from "../data/corpus.js";
import { longPathRisk, longPathWarning, windowsLongPaths } from "../data/long-paths.js";
import { findSyncFolder, syncFolderWarning } from "../data/sync-notice.js";
import { authDependencies } from "./auth-dependencies.js";
import { programFor } from "../instructions/pages.js";
import { dataConfig } from "../data/config.js";
import { onboardingConfig } from "./config.js";

const steps = onboardingConfig.steps;

export function onboardingPending(location: DataLocationState, signIn: JsonObject): readonly OnboardingStep[] {
  const pending: OnboardingStep[] = [];
  if (location.state !== dataConfig.status.states.ready) pending.push(steps.data as OnboardingStep);
  if (signIn.configured !== true) pending.push(steps.sign_in as OnboardingStep);
  else if (signIn.account_selected !== true) pending.push(steps.account as OnboardingStep);
  return pending;
}

export function onboardingNotice(configuration: ApplicationConfiguration, pending: readonly OnboardingStep[]): string {
  const settings = configuration.settings.onboarding;
  if (pending.length === 0) return settings.complete;
  return fill(settings.incomplete, { pending: pending.map((step) => settings.pending[step]).join(settings.separator), program: programFor(configuration) });
}

export interface ServerEntry {
  readonly name: string;
  readonly command: string;
  readonly args: readonly string[];
}

function chosenLocations(configuration: ApplicationConfiguration): readonly (readonly [string, string | undefined, boolean])[] {
  const options = configuration.settings.cli.options;
  return [
    [options.home, configuration.home, configuration.home_explicit],
    [options.profile, configuration.profile_path, configuration.profile_explicit],
    [options.data_home, configuration.data_home, configuration.data_source !== undefined && configuration.data_source !== "record"],
    [options.corpus_root, configuration.corpus_root, configuration.corpus_source !== undefined && configuration.corpus_source !== "installed"],
  ];
}

export function serverRegistration(configuration: ApplicationConfiguration): ServerEntry {
  const server = configuration.settings.onboarding.server;
  const locations = chosenLocations(configuration).filter((location): location is readonly [string, string, boolean] => location[2] && location[1] !== undefined);
  return {
    name: server.name,
    command: server.command,
    args: [configuration.entry_path, ...locations.flatMap(([option, value]) => [option, value])],
  };
}

export function serverEntry(configuration: ApplicationConfiguration): JsonObject {
  const entry = serverRegistration(configuration);
  return { ...entry, args: [...entry.args] };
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

export function permissionName(configuration: ApplicationConfiguration, scope: string): string {
  return scope.slice(scope.lastIndexOf(configuration.settings.directory_lookup.scope_separator) + 1).toLowerCase();
}

export function lookupScopes(configuration: ApplicationConfiguration, recorded: readonly string[] | undefined): readonly string[] {
  if (configuration.sign_in.settings.resources[configuration.settings.directory_lookup.resource] === undefined) return [];
  const chosen = new Set((configuration.authentication.directory_lookup ?? []).flatMap((kind) => configuration.lookup_kinds[kind] ?? []).map((scope) => scope.toLowerCase()));
  return (recorded ?? []).filter((scope) => chosen.has(permissionName(configuration, scope)));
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

interface CompactCorpus {
  readonly state?: JsonValue;
  readonly root?: JsonValue;
  readonly source?: JsonValue;
  readonly repository?: JsonValue;
  readonly ref?: JsonValue;
  readonly commit_short?: JsonValue;
  readonly commit_date?: JsonValue;
  readonly local_changes?: JsonValue;
  readonly update?: JsonValue;
  readonly next_step?: JsonValue;
  readonly value_sources?: JsonValue;
  readonly in_kind?: JsonValue;
  readonly capability_gaps?: JsonValue;
}

function compactCorpus(corpus: JsonObject): JsonObject {
  const keep = onboardingConfig.compact_corpus_fields as readonly (keyof CompactCorpus)[];
  const value_sources = corpus.value_sources as JsonObject | undefined;
  const in_kind = corpus.in_kind as JsonObject | undefined;
  const capability_gaps = corpus.capability_gaps as JsonObject | undefined;
  return { ...Object.fromEntries(keep.filter((key) => corpus[key] !== undefined).map((key) => [key, corpus[key]!])), ...(value_sources === undefined ? {} : { value_sources: value_sources.status ?? null }), ...(in_kind === undefined ? {} : { in_kind: in_kind.status ?? null }), ...(capability_gaps === undefined ? {} : { capability_gaps: capability_gaps.status ?? null }) } satisfies CompactCorpus;
}

interface ToDo {
  readonly pending: string;
  readonly need?: string;
  readonly action: string;
}

interface OperationalStatus {
  readonly operational: boolean;
  readonly message: string;
  readonly to_do?: readonly JsonObject[];
  readonly restart_required: boolean;
  readonly account?: string;
  readonly tenant_id?: string;
  readonly client_id?: string;
  readonly sign_in_option?: string;
  readonly data_state: string;
  readonly warnings?: JsonValue[];
  readonly downloads: string | null;
  readonly files_to_send: string | null;
  readonly corpus_root: string | null;
  readonly corpus: JsonObject;
  readonly directory_lookup: JsonObject;
  readonly program: string;
}

export function operationalStatus(configuration: ApplicationConfiguration, report: JsonObject, restartRequired: boolean): JsonObject {
  const settings = configuration.settings.onboarding;
  const onboarding = report.onboarding as unknown as { readonly pending: readonly OnboardingStep[] };
  const signIn = report.authentication as unknown as { readonly account?: { readonly username?: string } };
  const chosen = report.sign_in as unknown as { readonly mode: string; readonly tenant_id?: string; readonly client_id?: string };
  const data = report.data as unknown as { readonly state: string; readonly downloads?: string; readonly files?: string; readonly warnings?: readonly JsonValue[] };
  const program = programFor(configuration);
  const todo: JsonObject[] = onboarding.pending.map((step) => ({ pending: step, need: settings.pending[step], action: fill(settings.actions[step], { program }) } satisfies ToDo));
  if (restartRequired) todo.push({ pending: settings.restart_step, action: settings.restart } satisfies ToDo);
  const operational = todo.length === 0;
  return {
    operational,
    message: operational ? settings.complete : onboarding.pending.length === 0 ? settings.restart : onboardingNotice(configuration, onboarding.pending),
    ...(operational ? {} : { to_do: todo }),
    restart_required: restartRequired,
    ...(signIn.account?.username ? { account: signIn.account.username } : {}),
    ...(chosen.tenant_id === undefined ? {} : { tenant_id: chosen.tenant_id }),
    ...(chosen.client_id === undefined ? {} : { client_id: chosen.client_id }),
    ...(onboarding.pending.includes(steps.sign_in as OnboardingStep) ? {} : { sign_in_option: chosen.mode }),
    data_state: data.state,
    ...(data.warnings === undefined ? {} : { warnings: [...data.warnings] }),
    downloads: data.downloads ?? null,
    files_to_send: data.files ?? null,
    corpus_root: (report.install as unknown as { readonly corpus_root: string | null }).corpus_root,
    corpus: compactCorpus(report.corpus as JsonObject),
    directory_lookup: report.directory_lookup as JsonObject,
    program: programFor(configuration),
  } satisfies OperationalStatus;
}
