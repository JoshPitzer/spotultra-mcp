import type { JsonObject } from "@spotultra/gateway-core";
import { fill } from "../configuration/text.js";
import type { ApplicationConfiguration, CorpusMessage, CorpusSettings, CorpusSource, CorpusState, CorpusStatusStep, CorpusWayForward, RuntimeSettings } from "../configuration/types.js";
import { quoteArgument } from "../shared/launcher.js";
import { dataConfig } from "./config.js";
import { CorpusRefusal, CorpusRetrievalFailure, NpmFailure, NpmUnavailable, filesystemFailure } from "./corpus-errors.js";
import { corpusCheckDue } from "./corpus-freshness.js";
import type { CorpusInstallation, CorpusOutcome, CorpusSetupInput, CorpusStatusSnapshot, CorpusValues as Values } from "./corpus-types.js";

const corpusCodes = dataConfig.corpus;
const states = corpusCodes.states;
const errorText = new RegExp(dataConfig.npm.error_text_pattern.source, dataConfig.npm.error_text_pattern.flags);

function message(settings: CorpusSettings, key: CorpusMessage, values: Values): string {
  return fill(settings.messages[key], values);
}

function codeOf(key: CorpusMessage): string {
  return `${corpusCodes.code_prefix}${key}`;
}

function describeChange(settings: CorpusSettings, changes: JsonObject): string {
  const messages = settings.messages;
  return fill(messages.change_summary, {
    added: String(changes.added), removed: String(changes.removed), changed: String(changes.changed), retired: String(changes.retired),
    operations_before: String(changes.operations_before), operations_after: String(changes.operations_after),
  });
}

function dataHomeArgument(configuration: ApplicationConfiguration): string {
  return configuration.data_home === undefined ? "" : quoteArgument(configuration.data_home);
}

export function corpusSourceLabel(settings: RuntimeSettings, source: CorpusSource): string {
  if (source === "option") return settings.cli.options.corpus_root;
  if (source === "environment") return settings.environment.corpus_root;
  return settings.corpus.sources[source];
}

export function corpusInstallStep(configuration: ApplicationConfiguration, program: string): string {
  const messages = configuration.settings.corpus.messages;
  const step = configuration.data_home === undefined ? "without_data" : "install";
  return fill(messages.install_steps[step], {
    program, path: configuration.corpus_root ?? "", package: configuration.settings.corpus.package, data_root_argument: dataHomeArgument(configuration),
  });
}

export function corpusMaintenanceValues(configuration: ApplicationConfiguration, program: string): Values {
  return { program, package: configuration.settings.corpus.package, data_root_argument: dataHomeArgument(configuration), path: configuration.corpus_root ?? "" };
}

export function corpusSetupValues(input: CorpusSetupInput, target: string): Values {
  return { program: input.program, package: input.settings.package, data_root_argument: quoteArgument(input.data_root), path: target };
}

function errorLine(output: string): string {
  return errorText.exec(output)?.[1] ?? output;
}

function refusalMessage(settings: CorpusSettings, error: CorpusRefusal, base: Values): string {
  const files = error.key === "local_changes" ? { files: (error.details.files as readonly string[]).join(settings.messages.files_separator) } : {};
  return message(settings, error.key, { ...base, ...error.values, ...files });
}

function retrieval(settings: CorpusSettings, error: CorpusRetrievalFailure): CorpusRefusal {
  const failure = error.failure;
  const reasons = settings.messages.reasons;
  const kind = error.reason;
  const reason = kind === corpusCodes.reasons.timeout ? fill(reasons.timeout, { seconds: String(Math.round(settings.timeout_ms / corpusCodes.milliseconds_per_second)) })
    : kind === corpusCodes.reasons.other ? fill(reasons.other, { output: errorLine(failure.output) }) : reasons[kind];
  return new CorpusRefusal(error.key, { ...error.values, reason }, { reason: kind, npm_output: failure.output, ...error.details });
}

export function formatCorpusFailure(settings: CorpusSettings, error: unknown, base: Values, target: string): JsonObject {
  if (error instanceof NpmUnavailable) return { state: states.failed, path: target, error: { code: codeOf("npm_unavailable"), message: message(settings, "npm_unavailable", { ...base, reason: error.message }) } };
  if (error instanceof CorpusRetrievalFailure) return formatCorpusFailure(settings, retrieval(settings, error), base, target);
  if (error instanceof CorpusRefusal) return { state: states.failed, path: target, error: { code: codeOf(error.key), message: refusalMessage(settings, error, base), ...error.details } };
  const local = filesystemFailure(error, corpusCodes.stages.maintenance, { target_path: target });
  if (local !== undefined) return { state: states.failed, path: target, error: { code: codeOf(local.key), message: refusalMessage(settings, local, base), ...local.details } };
  throw error;
}

export function formatCorpusOutcome(settings: CorpusSettings, outcome: CorpusOutcome, base: Values, configuration?: ApplicationConfiguration): JsonObject {
  const result = outcome.result;
  const formatted = (): JsonObject => {
    switch (result.kind) {
      case "installed": {
        const { version, operations } = result;
        return { state: states.installed, version, operations, message: message(settings, "installed", { ...base, version, operations: String(operations) }) };
      }
      case "current":
        return { state: states.current, version: result.version, message: message(settings, "current", { ...base, version: result.version }) };
      case "updated": {
        const { version, previous, changes } = result;
        return { state: states.updated, version, previous, changes, message: message(settings, "updated", { ...base, previous, version, summary: describeChange(settings, changes) }) };
      }
      case "left_alone":
        return { state: states.left_alone, path: result.path, message: message(settings, "left_alone", base) };
      case "not_installed":
        return { state: states.not_installed, path: result.path, message: corpusInstallStep(configuration!, base.program!) };
      case "not_managed":
        return { state: states.not_managed, path: result.path, message: message(settings, "not_managed", { ...base, source: corpusSourceLabel(configuration!.settings, result.source) }) };
      case "up_to_date": {
        const { path, installed, available } = result;
        return { state: states.up_to_date, path, installed, available, message: message(settings, "up_to_date", { ...base, version: installed }) };
      }
      case "update_available": {
        const { path, installed, available, applicable, changes } = result;
        const values = { ...base, previous: installed, version: available, summary: describeChange(settings, changes) };
        return { state: states.update_available, applicable, path, installed, available, changes, message: message(settings, applicable ? "update_available" : "changes_blocked", values) };
      }
    }
  };
  const reply = formatted();
  return outcome.path === undefined ? reply : { path: outcome.path, ...reply };
}

function installedDetails(settings: CorpusSettings, installation: CorpusInstallation) {
  if (installation.kind === "unmanaged") return undefined;
  const { version, requested, checked, available } = installation;
  return {
    package: settings.package, version, requested_version: requested,
    update: { last_checked: checked, available_version: available, update_available: available !== version, check_due: corpusCheckDue(settings, checked) },
  };
}

export function formatCorpusStatus(configuration: ApplicationConfiguration, program: string, snapshot: CorpusStatusSnapshot): JsonObject {
  const settings = configuration.settings.corpus;
  const root = configuration.corpus_root;
  const source = configuration.corpus_source;
  const label = source === undefined ? null : corpusSourceLabel(configuration.settings, source);
  const state = (value: Exclude<CorpusState, "missing">, extra: JsonObject, values: Values = {}, step: CorpusStatusStep = value): JsonObject => ({
    state: value, root: root ?? null, source: label, ...extra, next_step: fill(settings.messages.status[step], { program, path: root ?? "", ...values }),
  });
  if (!snapshot.present) {
    const next = root !== undefined && source !== "installed" ? message(settings, "root_missing", { path: root, source: label ?? "" }) : corpusInstallStep(configuration, program);
    return { state: states.missing, root: root ?? null, source: label, next_step: next };
  }
  const inspection = snapshot.inspection;
  const details = installedDetails(settings, snapshot.installation);
  const base: JsonObject = {
    operations: inspection.operations, value_sources: inspection.value_sources,
    ...(inspection.in_kind === undefined ? {} : { in_kind: inspection.in_kind }),
    ...details,
  };
  const update = details?.update;
  const values = details === undefined ? {} : { version: details.version, available: details.update.available_version, last_checked: details.update.last_checked };
  if (!inspection.valid) {
    const forward: CorpusWayForward = update === undefined ? "forward_unmanaged" : update.update_available ? "forward_update" : "forward_checked";
    const reasoned = { ...values, reason: inspection.problem ?? "" };
    const found = state((inspection.operations_usable ? states.plans_unavailable : states.invalid) as Exclude<CorpusState, "missing">, base, reasoned);
    return { ...found, next_step: [found.next_step, fill(settings.messages.status[forward], { program, path: root!, ...reasoned })].join(settings.messages.status.separator) };
  }
  if (update === undefined) return state(states.ready as Exclude<CorpusState, "missing">, base);
  return state(states.ready as Exclude<CorpusState, "missing">, base, values, update.update_available ? "update_available" : update.check_due ? "check_due" : "current");
}
