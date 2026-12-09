import type { JsonObject } from "@spotultra/gateway-core";
import { fill } from "../configuration/text.js";
import type { ApplicationConfiguration, CorpusMessage, CorpusSettings, CorpusState, CorpusStatusStep, CorpusWayForward } from "../configuration/types.js";
import { quoteArgument } from "../instructions/launcher.js";
import { dataConfig } from "./config.js";
import { CorpusRefusal, CorpusRetrievalFailure, GitFailure, GitUnavailable, filesystemFailure } from "./corpus-errors.js";
import type { CorpusOutcome, CorpusSetupInput, CorpusStatusSnapshot, CorpusValues as Values } from "./corpus-types.js";

const corpusCodes = dataConfig.corpus;
const states = corpusCodes.states;

function message(settings: CorpusSettings, key: CorpusMessage, values: Values): string {
  return fill(settings.messages[key], values);
}

function codeOf(key: CorpusMessage): string {
  return `${corpusCodes.code_prefix}${key}`;
}

function short(settings: CorpusSettings, commit: string): string {
  return commit.slice(0, settings.commit_short_length);
}

function describeChange(settings: CorpusSettings, changes: JsonObject): string {
  const messages = settings.messages;
  return fill(messages.change_summary, {
    added: String(changes.added), removed: String(changes.removed), changed: String(changes.changed), retired: String(changes.retired),
    operations_before: String(changes.operations_before), operations_after: String(changes.operations_after),
  });
}

function dataHomeArgument(configuration: ApplicationConfiguration): string {
  return configuration.data_home === undefined ? configuration.settings.corpus.messages.placeholder_data_home : quoteArgument(configuration.data_home);
}

export function corpusInstallStep(configuration: ApplicationConfiguration, program: string): string {
  const messages = configuration.settings.corpus.messages;
  const step = configuration.corpus_repository === undefined ? "unconfigured" : configuration.data_home === undefined ? "without_data" : "install";
  return fill(messages.install_steps[step], {
    program, path: configuration.corpus_root ?? "", repository: configuration.corpus_repository ?? "", data_root_argument: dataHomeArgument(configuration),
  });
}

export function corpusMaintenanceValues(configuration: ApplicationConfiguration, program: string): Values {
  return { program, data_root_argument: dataHomeArgument(configuration), path: configuration.corpus_root ?? "" };
}

export function corpusSetupValues(input: CorpusSetupInput, target: string): Values {
  return { program: input.program, data_root_argument: quoteArgument(input.data_root), path: target };
}

function lastLine(output: string): string {
  return output.split(dataConfig.git.line_separator).map((line) => line.trim()).filter((line) => line.length > 0).at(-1) ?? output;
}

function refusalMessage(settings: CorpusSettings, error: CorpusRefusal, base: Values): string {
  const values = { ...base, ...error.values };
  if (values.commit !== undefined) values.commit = short(settings, values.commit);
  if (values.previous !== undefined) values.previous = short(settings, values.previous);
  if (error.key === "local_changes") values.files = (error.details.files as readonly string[]).join(settings.messages.files_separator);
  return message(settings, error.key, values);
}

function retrieval(settings: CorpusSettings, error: CorpusRetrievalFailure): CorpusRefusal {
  const failure = error.failure;
  const reasons = settings.messages.reasons;
  const kind = ([corpusCodes.reasons.access, corpusCodes.reasons.network] as ("access" | "network")[]).find((name) => settings.failure_output[name].some((text) => failure.output.includes(text)));
  const reason = failure.timed_out ? fill(reasons.timeout, { seconds: String(Math.round(settings.timeout_ms / corpusCodes.milliseconds_per_second)) })
    : kind === undefined ? fill(reasons.other, { output: lastLine(failure.output) }) : reasons[kind];
  return new CorpusRefusal(error.key, { ...error.values, reason }, { reason: failure.timed_out ? corpusCodes.reasons.timeout : kind ?? corpusCodes.reasons.other, git_output: failure.output, ...error.details });
}

export function formatCorpusFailure(settings: CorpusSettings, error: unknown, base: Values, target: string): JsonObject {
  if (error instanceof GitUnavailable) return { state: states.failed, path: target, error: { code: codeOf("git_unavailable"), message: message(settings, "git_unavailable", { ...base, reason: error.message, git_install: settings.git_install[process.platform] ?? settings.git_install.default }) } };
  if (error instanceof CorpusRetrievalFailure) return formatCorpusFailure(settings, retrieval(settings, error), base, target);
  if (error instanceof CorpusRefusal) return { state: states.failed, path: target, error: { code: codeOf(error.key), message: refusalMessage(settings, error, base), ...error.details } };
  if (error instanceof GitFailure) return { state: states.failed, path: target, error: { code: codeOf("git_failed"), message: message(settings, "git_failed", { ...base, output: lastLine(error.output) }), git_output: error.output } };
  const local = filesystemFailure(error, corpusCodes.stages.maintenance, { target_path: target });
  if (local !== undefined) return { state: states.failed, path: target, error: { code: codeOf(local.key), message: refusalMessage(settings, local, base), ...local.details } };
  throw error;
}

export function formatCorpusOutcome(settings: CorpusSettings, outcome: CorpusOutcome, base: Values, configuration?: ApplicationConfiguration): JsonObject {
  const result = outcome.result;
  const formatted = (): JsonObject => {
    switch (result.kind) {
      case "installed": {
        const { repository, ref, commit, operations } = result;
        return { state: states.installed, repository, ref, commit, operations, message: message(settings, "installed", { ...base, repository, commit: short(settings, commit), operations: String(operations) }) };
      }
      case "current": {
        const { repository, ref, commit } = result;
        return { state: states.current, repository, ref, commit, message: message(settings, "current", { ...base, repository, commit: short(settings, commit) }) };
      }
      case "updated": {
        const { repository, ref, commit, previous, changes } = result;
        return { state: states.updated, repository, ref, commit, previous, changes, message: message(settings, "updated", { ...base, repository, previous: short(settings, previous), commit: short(settings, commit), summary: describeChange(settings, changes) }) };
      }
      case "left_alone":
        return { state: states.left_alone, path: result.path, message: message(settings, "left_alone", base) };
      case "not_configured":
        return { state: states.not_installed, path: result.path, message: message(settings, "not_configured", base) };
      case "not_installed":
        return { state: states.not_installed, path: result.path, message: corpusInstallStep(configuration!, base.program!) };
      case "not_managed":
        return { state: states.not_managed, path: result.path, message: message(settings, "not_managed", { ...base, source: settings.sources[result.source] }) };
      case "up_to_date":
      case "update_available": {
        const { path, repository, ref, installed, available } = result;
        const common = { path, repository, ref, installed, available };
        const values = { ...base, repository, previous: short(settings, installed), ref, commit: short(settings, available) };
        if (result.kind === "up_to_date") return { state: states.up_to_date, ...common, message: message(settings, "up_to_date", values) };
        const { changes } = result;
        const summary = describeChange(settings, changes);
        if (result.blocked !== undefined) {
          return { state: states.update_available, applicable: false, blocked_by: result.blocked, ...common, changes, message: message(settings, result.blocked === corpusCodes.blocked.local_changes ? "changes_blocked" : "commits_blocked", { ...values, summary }) };
        }
        return { state: states.update_available, applicable: true, ...common, changes, message: message(settings, "update_available", { ...values, summary }) };
      }
    }
  };
  const reply = formatted();
  return outcome.path === undefined ? reply : { path: outcome.path, ...reply };
}

function installedDetails(settings: CorpusSettings, repository: Extract<CorpusStatusSnapshot, { readonly present: true }>["repository"]): JsonObject | undefined {
  if (repository.kind === "unmanaged") return {};
  if (repository.kind === "unavailable") return undefined;
  if (repository.kind === "unreadable") return { repository: null, ref: null, commit: null, commit_short: null, commit_date: null, local_changes: null };
  const { commit, date, ref, origin, changes, checked, available } = repository.details;
  const age = checked ? Date.now() - Date.parse(checked) : Number.POSITIVE_INFINITY;
  return {
    repository: origin || null, ref: ref || null, commit, commit_short: short(settings, commit), commit_date: date, local_changes: changes.length > 0,
    update: {
      last_checked: checked || null,
      available_commit: available ?? null,
      update_available: available !== undefined && available !== commit,
      check_due: !(age < settings.check_interval_ms),
    },
  };
}

export function formatCorpusStatus(configuration: ApplicationConfiguration, program: string, snapshot: CorpusStatusSnapshot): JsonObject {
  const settings = configuration.settings.corpus;
  const root = configuration.corpus_root;
  const source = configuration.corpus_source;
  const label = source === undefined ? null : settings.sources[source];
  const state = (value: Exclude<CorpusState, "missing">, extra: JsonObject, values: Values = {}, step: CorpusStatusStep = value): JsonObject => ({
    state: value, root: root ?? null, source: label, ...extra, next_step: fill(settings.messages.status[step], { program, path: root ?? "", ...values }),
  });
  if (!snapshot.present) {
    const next = root !== undefined && source !== "installed" ? message(settings, "root_missing", { path: root, source: label ?? "" }) : corpusInstallStep(configuration, program);
    return { state: states.missing, root: root ?? null, source: label, ...(source === "installed" && configuration.corpus_repository !== undefined ? { repository: configuration.corpus_repository } : {}), next_step: next };
  }
  const inspection = snapshot.inspection;
  const details = installedDetails(settings, snapshot.repository);
  const base: JsonObject = {
    operations: inspection.operations, value_sources: inspection.value_sources,
    ...(inspection.in_kind === undefined ? {} : { in_kind: inspection.in_kind }),
    ...(inspection.capability_gaps === undefined ? {} : { capability_gaps: inspection.capability_gaps }),
    ...(details === undefined ? {} : details),
  };
  const update = details?.update as { readonly last_checked: string | null; readonly available_commit: string | null; readonly update_available: boolean; readonly check_due: boolean } | undefined;
  if (!inspection.valid) {
    const forward: CorpusWayForward = update === undefined ? "forward_unmanaged" : update.update_available ? "forward_update" : "forward_checked";
    const values = { reason: inspection.problem ?? "", available: update?.available_commit == null ? "" : short(settings, update.available_commit), last_checked: update?.last_checked ?? settings.messages.never_checked };
    const found = state((inspection.operations_usable ? states.plans_unavailable : states.invalid) as Exclude<CorpusState, "missing">, base, values);
    return { ...found, next_step: [found.next_step, fill(settings.messages.status[forward], { program, path: root!, ...values })].join(settings.messages.status.separator) };
  }
  if (details === undefined) return state(states.git_unavailable as Exclude<CorpusState, "missing">, base);
  if (update === undefined) return state(states.ready as Exclude<CorpusState, "missing">, base);
  const values = {
    commit: String(details.commit_short), available: update.available_commit === null ? "" : short(settings, update.available_commit),
    last_checked: update.last_checked ?? settings.messages.never_checked,
  };
  return state(states.ready as Exclude<CorpusState, "missing">, base, values, update.update_available ? "update_available" : update.check_due ? "check_due" : "current");
}
