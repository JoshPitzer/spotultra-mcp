import type { JsonObject, JsonValue } from "@spotultra/gateway-core";
import { fill } from "../configuration/text.js";
import type { ApplicationConfiguration, OnboardingStep } from "../configuration/types.js";
import { programFor } from "../instructions/pages.js";
import { onboardingConfig } from "../onboarding/config.js";

const steps = onboardingConfig.steps;

export function onboardingNotice(configuration: ApplicationConfiguration, pending: readonly OnboardingStep[]): string {
  const settings = configuration.settings.onboarding;
  if (pending.length === 0) return settings.complete;
  return fill(settings.incomplete, { pending: pending.map((step) => settings.pending[step]).join(settings.separator), program: programFor(configuration) });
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
