import type { JsonObject, JsonValue } from "@spotultra/gateway-core";
import { fill } from "../configuration/text.js";
import type { ApplicationConfiguration, OnboardingStep } from "../configuration/types.js";
import { programFor } from "../instructions/pages.js";
import { onboardingConfig } from "../configuration/onboarding.js";

import type { CorpusReport, StatusReport } from "../shared/status-report.js";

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

function compactCorpus(corpus: CorpusReport): JsonObject {
  const keep = onboardingConfig.compact_corpus_fields as readonly (keyof CompactCorpus)[];
  const value_sources = corpus.value_sources;
  const in_kind = corpus.in_kind;
  const capability_gaps = corpus.capability_gaps;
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

export function operationalStatus(configuration: ApplicationConfiguration, report: StatusReport, restartRequired: boolean): JsonObject {
  const settings = configuration.settings.onboarding;
  const onboarding = report.onboarding;
  const signIn = report.authentication;
  const chosen = report.sign_in;
  const data = report.data;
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
    ...(onboarding.pending.includes(steps.sign_in) ? {} : { sign_in_option: chosen.mode }),
    data_state: data.state,
    ...(data.warnings === undefined ? {} : { warnings: [...data.warnings] }),
    downloads: data.downloads ?? null,
    files_to_send: data.files ?? null,
    corpus_root: report.install.corpus_root,
    corpus: compactCorpus(report.corpus),
    directory_lookup: report.directory_lookup,
    program: programFor(configuration),
  } satisfies OperationalStatus;
}
