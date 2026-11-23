import type { Authentication } from "@spotultra/authentication";
import type { JsonObject } from "@spotultra/gateway-core";
import { fill } from "../configuration/text.js";
import type { ApplicationConfiguration, OnboardingStep } from "../configuration/types.js";
import { dataLocationState, dataStatus, type DataLocationState } from "../data/status.js";
import { corpusStatus, type CorpusInspector } from "../data/corpus.js";
import { programFor } from "../instructions/pages.js";
import { cliInstallStatus } from "../data/cli-install.js";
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

export function serverEntry(configuration: ApplicationConfiguration): JsonObject {
  const server = configuration.settings.onboarding.server;
  return {
    name: server.name,
    command: server.command,
    args: [configuration.entry_path, ...(configuration.corpus_root === undefined || configuration.corpus_source === "installed" ? [] : [configuration.settings.cli.options.corpus_root, configuration.corpus_root])],
  };
}

export function onboardingStatus(configuration: ApplicationConfiguration, pending: readonly OnboardingStep[]): JsonObject {
  return {
    complete: pending.length === 0,
    pending: [...pending],
    actions: pending.map((step) => fill(configuration.settings.onboarding.actions[step], { program: programFor(configuration) })),
    next_step: onboardingNotice(configuration, pending),
  };
}

function permissionName(configuration: ApplicationConfiguration, scope: string): string {
  return scope.slice(scope.lastIndexOf(configuration.settings.directory_lookup.scope_separator) + 1).toLowerCase();
}

export function lookupScopes(configuration: ApplicationConfiguration, recorded: readonly string[] | undefined): readonly string[] {
  if (configuration.sign_in.settings.resources[configuration.settings.directory_lookup.resource] === undefined) return [];
  const chosen = new Set((configuration.authentication.directory_lookup ?? []).flatMap((kind) => configuration.lookup_kinds[kind] ?? []).map((scope) => scope.toLowerCase()));
  return (recorded ?? []).filter((scope) => chosen.has(permissionName(configuration, scope)));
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
  return { enabled: enabled.length > 0, kinds, chosen, message };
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
    },
    server: serverEntry(configuration),
    sign_in: {
      mode: chosen.mode,
      ...(chosen.tenant_id === undefined ? {} : { tenant_id: chosen.tenant_id }),
      ...(chosen.client_id === undefined ? {} : { client_id: chosen.client_id }),
    },
    data: dataStatus(configuration, location),
    corpus: await corpusStatus(configuration, inspector, programFor(configuration)),
    directory_lookup: directoryLookup(configuration, signIn),
    cli: await cliInstallStatus(configuration, location, programFor(configuration)),
    authentication: signIn,
  };
}

function compactCorpus(corpus: JsonObject): JsonObject {
  const keep = ["state", "root", "source", "repository", "ref", "commit_short", "commit_date", "local_changes", "update", "next_step"];
  const value_sources = corpus.value_sources as JsonObject | undefined;
  const in_kind = corpus.in_kind as JsonObject | undefined;
  const capability_gaps = corpus.capability_gaps as JsonObject | undefined;
  return { ...Object.fromEntries(keep.filter((key) => corpus[key] !== undefined).map((key) => [key, corpus[key]!])), ...(value_sources === undefined ? {} : { value_sources: value_sources.status ?? null }), ...(in_kind === undefined ? {} : { in_kind: in_kind.status ?? null }), ...(capability_gaps === undefined ? {} : { capability_gaps: capability_gaps.status ?? null }) };
}

export function operationalStatus(configuration: ApplicationConfiguration, report: JsonObject, restartRequired: boolean): JsonObject {
  const settings = configuration.settings.onboarding;
  const onboarding = report.onboarding as unknown as { readonly pending: readonly OnboardingStep[] };
  const signIn = report.authentication as unknown as { readonly account?: { readonly username?: string } };
  const chosen = report.sign_in as unknown as { readonly mode: string; readonly tenant_id?: string; readonly client_id?: string };
  const data = report.data as unknown as { readonly state: string; readonly downloads?: string; readonly files?: string };
  const program = programFor(configuration);
  const todo: JsonObject[] = onboarding.pending.map((step) => ({ pending: step, need: settings.pending[step], action: fill(settings.actions[step], { program }) }));
  if (restartRequired) todo.push({ pending: settings.restart_step, action: settings.restart });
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
    downloads: data.downloads ?? null,
    files_to_send: data.files ?? null,
    corpus_root: (report.install as unknown as { readonly corpus_root: string | null }).corpus_root,
    corpus: compactCorpus(report.corpus as JsonObject),
    directory_lookup: report.directory_lookup as JsonObject,
    cli: report.cli as JsonObject,
    program: programFor(configuration),
  };
}
