import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { realpath, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import type { JsonObject } from "@spotultra/gateway-core";
import { fill } from "../configuration/text.js";
import { configurationConfig } from "../configuration/config.js";
import type { ApplicationConfiguration, CorpusMessage, CorpusSettings, CorpusState, CorpusStatusStep, CorpusWayForward } from "../configuration/types.js";
import { quoteArgument } from "../instructions/launcher.js";
import { dataConfig } from "./config.js";
import { promoteCorpus } from "./corpus-promote.js";

const { corpus: corpusCodes, git: gitArguments } = dataConfig;
const states = corpusCodes.states;
const unsafeValue = new RegExp(gitArguments.unsafe_value.source, gitArguments.unsafe_value.flags);
const directoryOption = gitArguments.directory_option;

export interface CorpusInspection {
  readonly valid: boolean;
  readonly operations_usable: boolean;
  readonly operations: number;
  readonly value_sources: JsonObject;
  readonly in_kind?: JsonObject;
  readonly capability_gaps?: JsonObject;
  readonly problem?: string;
}

export interface CorpusRevision {
  readonly operations: readonly string[];
  readonly retired: readonly string[];
}

export interface CorpusChange {
  readonly added: readonly string[];
  readonly removed: readonly string[];
  readonly changed: readonly string[];
  readonly retired: readonly string[];
}

export interface CorpusInspector {
  readonly index_file: string;
  content(root: string): Promise<readonly string[]>;
  inspect(root: string): Promise<CorpusInspection>;
  revision(read: (path: string) => Promise<string>): Promise<CorpusRevision>;
  change(before: CorpusRevision, after: CorpusRevision, paths: readonly string[]): CorpusChange;
}

export interface CorpusMaintenanceInput {
  readonly configuration: ApplicationConfiguration;
  readonly program: string;
  readonly inspector: CorpusInspector;
}

export interface CorpusSetupInput {
  readonly data_root: string;
  readonly directory: string;
  readonly repository?: string;
  readonly repository_explicit: boolean;
  readonly ref?: string;
  readonly update: boolean;
  readonly program: string;
  readonly settings: CorpusSettings;
  readonly inspector: CorpusInspector;
}

type Values = Readonly<Record<string, string>>;

class GitUnavailable extends Error {}

class GitFailure extends Error {
  constructor(readonly output: string, readonly timed_out: boolean) {
    super(output);
  }
}

class ContentUnreadable extends Error {}

class CorpusRefusal extends Error {
  constructor(readonly code: string, message: string, readonly details: JsonObject = {}) {
    super(message);
  }
}

function git(settings: CorpusSettings, args: readonly string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(settings.git_command, [...args], {
      timeout: settings.timeout_ms,
      maxBuffer: settings.max_buffer_bytes,
      windowsHide: true,
      env: { ...process.env, ...settings.git_environment },
    }, (error, stdout, stderr) => {
      if (error === null) { resolve(stdout.trimEnd()); return; }
      if ((error as NodeJS.ErrnoException).code === configurationConfig.files.missing_error) { reject(new GitUnavailable(error.message)); return; }
      const output = String(stderr).trim() || error.message;
      if (settings.failure_output.git_missing.some((text) => output.includes(text))) { reject(new GitUnavailable(lastLine(output))); return; }
      reject(new GitFailure(output, error.killed === true && typeof (error as NodeJS.ErrnoException).code !== "string"));
    });
  });
}

function remoteGit(settings: CorpusSettings, repository: string, args: readonly string[]): Promise<string> {
  if (repository !== settings.repository) return git(settings, args);
  return git(settings, [...gitArguments.anonymous.map((argument) => fill(argument, { repository })), ...args]);
}

function lastLine(output: string): string {
  return output.split(gitArguments.line_separator).map((line) => line.trim()).filter((line) => line.length > 0).at(-1) ?? output;
}

async function present(path: string): Promise<boolean> {
  return stat(path).then((status) => status.isDirectory(), () => false);
}

function message(settings: CorpusSettings, key: CorpusMessage, values: Values): string {
  return fill(settings.messages[key], values);
}

function refused(settings: CorpusSettings, code: CorpusMessage, values: Values, details: JsonObject = {}): CorpusRefusal {
  return new CorpusRefusal(codeOf(code), message(settings, code, values), details);
}

function codeOf(key: CorpusMessage): string {
  return `${corpusCodes.code_prefix}${key}`;
}

function unsafe(value: string | undefined): boolean {
  return value !== undefined && (value.startsWith(gitArguments.option_prefix) || unsafeValue.test(value));
}

function orEmpty(pending: Promise<string>): Promise<string> {
  return pending.catch((error: unknown) => {
    if (error instanceof GitUnavailable) throw error;
    return "";
  });
}

function short(settings: CorpusSettings, commit: string): string {
  return commit.slice(0, settings.commit_short_length);
}

function readerAt(settings: CorpusSettings, directory: string, commit: string): (path: string) => Promise<string> {
  return (path) => git(settings, [directoryOption, directory, gitArguments.show, `${commit}${gitArguments.object_separator}${path}`]);
}

async function recordCheck(settings: CorpusSettings, directory: string): Promise<void> {
  await git(settings, [directoryOption, directory, gitArguments.config, settings.checked_config_key, new Date().toISOString()]);
}

async function changeBetween(settings: CorpusSettings, inspector: CorpusInspector, directory: string, previous: string, after: CorpusRevision, commit: string): Promise<JsonObject> {
  const before = await inspector.revision(readerAt(settings, directory, previous));
  const paths = (await git(settings, [directoryOption, directory, ...gitArguments.changed_paths, previous, commit])).split(gitArguments.path_separator).filter((path) => path.length > 0);
  const change = inspector.change(before, after, paths);
  const limit = settings.max_listed_changes;
  return {
    operations_before: before.operations.length, operations_after: after.operations.length,
    added: change.added.length, removed: change.removed.length, changed: change.changed.length, retired: change.retired.length,
    examples: { added: change.added.slice(0, limit), removed: change.removed.slice(0, limit), changed: change.changed.slice(0, limit), retired: change.retired.slice(0, limit) },
  };
}

function describeChange(settings: CorpusSettings, changes: JsonObject): string {
  const messages = settings.messages;
  return fill(messages.change_summary, {
    added: String(changes.added), removed: String(changes.removed), changed: String(changes.changed), retired: String(changes.retired),
    operations_before: String(changes.operations_before), operations_after: String(changes.operations_after),
  });
}

function retrieval(settings: CorpusSettings, code: "retrieve_failed" | "fetch_failed" | "check_failed", values: Values, error: unknown): CorpusRefusal {
  if (error instanceof GitUnavailable || !(error instanceof GitFailure)) throw error;
  const reasons = settings.messages.reasons;
  const kind = ([corpusCodes.reasons.access, corpusCodes.reasons.network] as ("access" | "network")[]).find((name) => settings.failure_output[name].some((text) => error.output.includes(text)));
  const reason = error.timed_out ? fill(reasons.timeout, { seconds: String(Math.round(settings.timeout_ms / corpusCodes.milliseconds_per_second)) })
    : kind === undefined ? fill(reasons.other, { output: lastLine(error.output) }) : reasons[kind];
  return refused(settings, code, { ...values, reason }, { reason: error.timed_out ? corpusCodes.reasons.timeout : kind ?? corpusCodes.reasons.other, git_output: error.output });
}

async function resolveRef(settings: CorpusSettings, directory: string, values: Values, ref: string | undefined): Promise<{ readonly label: string; readonly commit: string }> {
  if (ref === undefined) {
    const head = await git(settings, [directoryOption, directory, ...gitArguments.origin_head]).catch(() => "");
    const label = head.startsWith(gitArguments.origin_prefix) ? head.slice(gitArguments.origin_prefix.length) : head;
    if (!label) throw refused(settings, "ref_unknown", { ...values, ref: gitArguments.head });
    return { label, commit: await git(settings, [directoryOption, directory, ...gitArguments.verify, `${gitArguments.remote_ref_prefix}${label}${gitArguments.commit_suffix}`]) };
  }
  for (const candidate of [`${gitArguments.remote_ref_prefix}${ref}${gitArguments.commit_suffix}`, `${gitArguments.tag_ref_prefix}${ref}${gitArguments.commit_suffix}`, `${ref}${gitArguments.commit_suffix}`]) {
    const commit = await git(settings, [directoryOption, directory, ...gitArguments.verify, candidate]).catch(() => "");
    if (commit) return { label: ref, commit };
  }
  throw refused(settings, "ref_unknown", { ...values, ref });
}

async function sparse(settings: CorpusSettings, directory: string, paths: readonly string[]): Promise<void> {
  await git(settings, [directoryOption, directory, ...gitArguments.sparse, ...paths.map((path) => `${gitArguments.sparse_root}${path}`)]);
}

async function checkout(settings: CorpusSettings, inspector: CorpusInspector, directory: string, commit: string): Promise<void> {
  await git(settings, [directoryOption, directory, ...gitArguments.checkout, commit]);
  let paths: readonly string[];
  try { paths = await inspector.content(directory); }
  catch (error) { throw new ContentUnreadable(error instanceof Error ? error.message : String(error)); }
  await sparse(settings, directory, paths);
}

async function usable(settings: CorpusSettings, inspector: CorpusInspector, directory: string, commit: string): Promise<string | undefined> {
  try { await checkout(settings, inspector, directory, commit); }
  catch (error) {
    if (error instanceof ContentUnreadable) return error.message;
    throw error;
  }
  const inspection = await inspector.inspect(directory);
  return inspection.valid ? undefined : inspection.problem ?? "";
}

function filesystemFailure(settings: CorpusSettings, error: unknown, stage: string, paths: JsonObject): CorpusRefusal | undefined {
  if (!(error instanceof Error)) return undefined;
  const { code, syscall } = error as NodeJS.ErrnoException;
  if (typeof code !== "string" || !new RegExp(corpusCodes.filesystem.code_pattern.source, corpusCodes.filesystem.code_pattern.flags).test(code)) return undefined;
  const operation = typeof syscall === "string" && new RegExp(corpusCodes.filesystem.operation_pattern.source, corpusCodes.filesystem.operation_pattern.flags).test(syscall) ? syscall : corpusCodes.filesystem.operation;
  return new CorpusRefusal(codeOf("filesystem_failed"), message(settings, "filesystem_failed", { stage, operation, code }), {
    stage, operation, filesystem_code: code, ...paths,
  });
}

async function install(input: CorpusSetupInput, target: string, repository: string, base: Values): Promise<JsonObject> {
  const { settings, inspector } = input;
  const values = { ...base, repository };
  const staging = join(input.data_root, settings.staging_prefix + randomBytes(settings.staging_bytes).toString(settings.staging_encoding as BufferEncoding));
  const paths = { staging_path: staging, target_path: target };
  let stage = corpusCodes.stages.clone;
  let result: JsonObject | undefined;
  let primary: unknown;
  try {
    try { await remoteGit(settings, repository, [...gitArguments.clone, repository, staging]); }
    catch (error) { throw retrieval(settings, "retrieve_failed", values, error); }
    if (!await git(settings, [directoryOption, staging, ...gitArguments.any_ref])) throw refused(settings, "empty", values);
    stage = corpusCodes.stages.validate;
    await sparse(settings, staging, [inspector.index_file]);
    const { label, commit } = await resolveRef(settings, staging, values, input.ref);
    const revision = await inspector.revision(readerAt(settings, staging, commit));
    const problem = await usable(settings, inspector, staging, commit);
    if (problem !== undefined) throw refused(settings, "invalid", { ...values, commit: short(settings, commit), reason: problem });
    await git(settings, [directoryOption, staging, gitArguments.config, settings.ref_config_key, label]);
    await recordCheck(settings, staging);
    stage = corpusCodes.stages.promote;
    await promoteCorpus(staging, target);
    result = {
      state: states.installed, repository, ref: label, commit, operations: revision.operations.length,
      message: message(settings, "installed", { ...values, commit: short(settings, commit), operations: String(revision.operations.length) }),
    };
  } catch (error) {
    primary = filesystemFailure(settings, error, stage, paths) ?? error;
  }
  try { await rm(staging, { recursive: true, force: true }); }
  catch (error) {
    const cleanup = filesystemFailure(settings, error, corpusCodes.stages.cleanup, paths);
    if (primary === undefined) primary = cleanup ?? error;
    else if (primary instanceof CorpusRefusal && cleanup !== undefined) {
      primary = new CorpusRefusal(primary.code, primary.message, { ...primary.details, cleanup_error: cleanup.details });
    }
  }
  if (primary !== undefined) throw primary;
  return result!;
}

interface Managed {
  readonly repository: string;
  readonly previous: string;
  readonly blocked?: "local_changes" | "local_commits";
  readonly changes: readonly string[];
}

type Blocked = NonNullable<Managed["blocked"]>;

async function managed(settings: CorpusSettings, target: string, base: Values, explicit?: string): Promise<Managed> {
  const top = await orEmpty(git(settings, [directoryOption, target, ...gitArguments.top_level]));
  if (!top || await realpath(top).catch(() => top) !== await realpath(target)) throw refused(settings, "not_repository", base);
  const origin = await orEmpty(git(settings, [directoryOption, target, gitArguments.config, gitArguments.config_get, gitArguments.origin_url]));
  if (!origin) throw refused(settings, "not_repository", base);
  const repository = explicit ?? origin;
  if (origin !== repository) throw refused(settings, "foreign_origin", { ...base, repository, origin });
  const changes = (await git(settings, [directoryOption, target, ...gitArguments.status])).split(gitArguments.line_separator).filter((line) => line.length > 0).map((line) => line.slice(gitArguments.status_prefix_chars));
  const previous = await git(settings, [directoryOption, target, ...gitArguments.head_commit]);
  if (changes.length) return { repository, previous, blocked: corpusCodes.blocked.local_changes as Blocked, changes };
  if (Number(await git(settings, [directoryOption, target, ...gitArguments.unpushed_count])) > 0) return { repository, previous, blocked: corpusCodes.blocked.local_commits as Blocked, changes };
  return { repository, previous, changes };
}

function blockedRefusal(settings: CorpusSettings, state: Managed, values: Values): CorpusRefusal {
  if (state.blocked === corpusCodes.blocked.local_changes) {
    const files = state.changes.slice(0, settings.max_listed_changes);
    return refused(settings, "local_changes", { ...values, files: files.join(settings.messages.files_separator) }, { files, changed: state.changes.length });
  }
  return refused(settings, "local_commits", values);
}

async function fetched(settings: CorpusSettings, target: string, repository: string, values: Values, code: "fetch_failed" | "check_failed", ref: string | undefined): Promise<{ readonly label: string; readonly commit: string }> {
  try { await remoteGit(settings, repository, [directoryOption, target, ...gitArguments.fetch]); }
  catch (error) { throw retrieval(settings, code, values, error); }
  await recordCheck(settings, target);
  const stored = await git(settings, [directoryOption, target, gitArguments.config, gitArguments.config_get, settings.ref_config_key]).catch(() => "");
  return resolveRef(settings, target, values, ref ?? (stored || undefined));
}

async function update(input: CorpusSetupInput, target: string, base: Values): Promise<JsonObject> {
  const { settings, inspector } = input;
  const state = await managed(settings, target, base, input.repository_explicit ? input.repository : undefined);
  const values = { ...base, repository: state.repository, commit: short(settings, state.previous) };
  if (state.blocked !== undefined) throw blockedRefusal(settings, state, values);
  const { previous, repository } = state;
  const { label, commit } = await fetched(settings, target, repository, values, "fetch_failed", input.ref);
  if (commit === previous) {
    await git(settings, [directoryOption, target, gitArguments.config, settings.ref_config_key, label]);
    return { state: states.current, repository, ref: label, commit, message: message(settings, "current", { ...values, commit: short(settings, commit) }) };
  }
  const after = await inspector.revision(readerAt(settings, target, commit));
  const changes = await changeBetween(settings, inspector, target, previous, after, commit);
  const problem = await usable(settings, inspector, target, commit);
  if (problem !== undefined) {
    await checkout(settings, inspector, target, previous);
    throw refused(settings, "update_invalid", { ...values, commit: short(settings, commit), previous: short(settings, previous), reason: problem });
  }
  await git(settings, [directoryOption, target, gitArguments.config, settings.ref_config_key, label]);
  return {
    state: states.updated, repository, ref: label, commit, previous, changes,
    message: message(settings, "updated", { ...values, previous: short(settings, previous), commit: short(settings, commit), summary: describeChange(settings, changes) }),
  };
}

function failure(settings: CorpusSettings, error: unknown, base: Values, target: string): JsonObject {
  if (error instanceof GitUnavailable) return { state: states.failed, path: target, error: { code: codeOf("git_unavailable"), message: message(settings, "git_unavailable", { ...base, reason: error.message, git_install: settings.git_install[process.platform] ?? settings.git_install.default }) } };
  if (error instanceof CorpusRefusal) return { state: states.failed, path: target, error: { code: error.code, message: error.message, ...error.details } };
  if (error instanceof GitFailure) return { state: states.failed, path: target, error: { code: codeOf("git_failed"), message: message(settings, "git_failed", { ...base, output: lastLine(error.output) }), git_output: error.output } };
  const local = filesystemFailure(settings, error, corpusCodes.stages.maintenance, { target_path: target });
  if (local !== undefined) return { state: states.failed, path: target, error: { code: local.code, message: local.message, ...local.details } };
  throw error;
}

function dataHomeArgument(configuration: ApplicationConfiguration): string {
  return configuration.data_home === undefined ? configuration.settings.corpus.messages.placeholder_data_home : quoteArgument(configuration.data_home);
}

function installedTarget(input: CorpusMaintenanceInput): { readonly target?: string; readonly base: Values; readonly reply?: JsonObject } {
  const { configuration, program } = input;
  const settings = configuration.settings.corpus;
  const target = configuration.corpus_root;
  const base: Values = { program, data_root_argument: dataHomeArgument(configuration), path: target ?? "" };
  if (target === undefined || configuration.corpus_source === undefined) return { base, reply: { state: states.not_installed, path: null, message: corpusInstallStep(configuration, program) } };
  if (configuration.corpus_source !== "installed") return { base, reply: { state: states.not_managed, path: target, message: message(settings, "not_managed", { ...base, source: settings.sources[configuration.corpus_source] }) } };
  return { target, base };
}

export async function checkCorpus(input: CorpusMaintenanceInput): Promise<JsonObject> {
  const settings = input.configuration.settings.corpus;
  const { target, base, reply } = installedTarget(input);
  if (target === undefined) return reply!;
  if (!await present(target)) return { state: states.not_installed, path: target, message: corpusInstallStep(input.configuration, input.program) };
  try {
    const state = await managed(settings, target, base);
    const values = { ...base, repository: state.repository, previous: short(settings, state.previous) };
    const { label, commit } = await fetched(settings, target, state.repository, values, "check_failed", undefined);
    const common = { path: target, repository: state.repository, ref: label, installed: state.previous, available: commit };
    if (commit === state.previous) return { state: states.up_to_date, ...common, message: message(settings, "up_to_date", { ...values, ref: label, commit: short(settings, commit) }) };
    const available = { ...values, ref: label, commit: short(settings, commit) };
    const after = await input.inspector.revision(readerAt(settings, target, commit));
    const changes = await changeBetween(settings, input.inspector, target, state.previous, after, commit);
    const summary = describeChange(settings, changes);
    if (state.blocked !== undefined) {
      return { state: states.update_available, applicable: false, blocked_by: state.blocked, ...common, changes, message: message(settings, state.blocked === corpusCodes.blocked.local_changes ? "changes_blocked" : "commits_blocked", { ...available, summary }) };
    }
    return { state: states.update_available, applicable: true, ...common, changes, message: message(settings, "update_available", { ...available, summary }) };
  } catch (error) {
    return failure(settings, error, base, target);
  }
}

export async function updateCorpus(input: CorpusMaintenanceInput): Promise<JsonObject> {
  const settings = input.configuration.settings.corpus;
  const { target, base, reply } = installedTarget(input);
  if (target === undefined) return reply!;
  if (!await present(target)) return { state: states.not_installed, path: target, message: corpusInstallStep(input.configuration, input.program) };
  try {
    return { path: target, ...await update({
      data_root: input.configuration.data_home ?? "", directory: "", repository_explicit: false, update: true,
      program: input.program, settings, inspector: input.inspector,
    }, target, base) };
  } catch (error) {
    return failure(settings, error, base, target);
  }
}

export async function setupCorpus(input: CorpusSetupInput): Promise<JsonObject> {
  const { settings } = input;
  const target = join(input.data_root, input.directory);
  const base: Values = { program: input.program, data_root_argument: quoteArgument(input.data_root), path: target };
  try {
    if (unsafe(input.repository) || unsafe(input.ref)) throw refused(settings, "ref_unknown", { ...base, repository: input.repository ?? "", ref: input.ref ?? "" });
    if (await present(target)) {
      if (!input.update) {
        const inspection = await input.inspector.inspect(target);
        if (!inspection.valid) throw refused(settings, "existing_invalid", { ...base, reason: inspection.problem ?? "" });
        return { state: states.left_alone, path: target, message: message(settings, "left_alone", base) };
      }
      return { path: target, ...await update(input, target, base) };
    }
    if (input.repository === undefined) return { state: states.not_installed, path: target, message: message(settings, "not_configured", base) };
    return { path: target, ...await install(input, target, input.repository, base) };
  } catch (error) {
    return failure(settings, error, base, target);
  }
}

async function localRef(settings: CorpusSettings, root: string, ref: string): Promise<string | undefined> {
  for (const candidate of [`${gitArguments.remote_ref_prefix}${ref}${gitArguments.commit_suffix}`, `${gitArguments.tag_ref_prefix}${ref}${gitArguments.commit_suffix}`]) {
    const commit = await git(settings, [directoryOption, root, ...gitArguments.verify, candidate]).catch(() => "");
    if (commit) return commit;
  }
  return undefined;
}

async function installedDetails(settings: CorpusSettings, root: string): Promise<JsonObject | undefined> {
  try {
    const commit = await git(settings, [directoryOption, root, ...gitArguments.head_commit]);
    const [date, ref, origin, changes, checked] = await Promise.all([
      git(settings, [directoryOption, root, ...gitArguments.commit_date]),
      git(settings, [directoryOption, root, gitArguments.config, gitArguments.config_get, settings.ref_config_key]).catch(() => ""),
      git(settings, [directoryOption, root, gitArguments.config, gitArguments.config_get, gitArguments.origin_url]).catch(() => ""),
      git(settings, [directoryOption, root, ...gitArguments.status]),
      git(settings, [directoryOption, root, gitArguments.config, gitArguments.config_get, settings.checked_config_key]).catch(() => ""),
    ]);
    const available = ref ? await localRef(settings, root, ref) : undefined;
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
  } catch (error) {
    if (error instanceof GitUnavailable) return undefined;
    return { repository: null, ref: null, commit: null, commit_short: null, commit_date: null, local_changes: null };
  }
}

export function corpusInstallStep(configuration: ApplicationConfiguration, program: string): string {
  const messages = configuration.settings.corpus.messages;
  const step = configuration.corpus_repository === undefined ? "unconfigured" : configuration.data_home === undefined ? "without_data" : "install";
  return fill(messages.install_steps[step], {
    program, path: configuration.corpus_root ?? "", repository: configuration.corpus_repository ?? "", data_root_argument: dataHomeArgument(configuration),
  });
}

export async function corpusCommit(configuration: ApplicationConfiguration): Promise<string | null> {
  if (configuration.corpus_root === undefined || configuration.corpus_source !== "installed" || !await present(configuration.corpus_root)) return null;
  return git(configuration.settings.corpus, [directoryOption, configuration.corpus_root, ...gitArguments.head_commit]).catch(() => null);
}

export async function corpusAvailable(configuration: ApplicationConfiguration): Promise<boolean> {
  return configuration.corpus_root !== undefined && present(configuration.corpus_root);
}

export async function corpusStatus(configuration: ApplicationConfiguration, inspector: CorpusInspector, program: string): Promise<JsonObject> {
  const settings = configuration.settings.corpus;
  const root = configuration.corpus_root;
  const source = configuration.corpus_source;
  const label = source === undefined ? null : settings.sources[source];
  const state = (value: Exclude<CorpusState, "missing">, extra: JsonObject, values: Values = {}, step: CorpusStatusStep = value): JsonObject => ({
    state: value, root: root ?? null, source: label, ...extra, next_step: fill(settings.messages.status[step], { program, path: root ?? "", ...values }),
  });
  if (root === undefined || !await present(root)) {
    const next = root !== undefined && source !== "installed" ? message(settings, "root_missing", { path: root, source: label ?? "" }) : corpusInstallStep(configuration, program);
    return { state: states.missing, root: root ?? null, source: label, ...(source === "installed" && configuration.corpus_repository !== undefined ? { repository: configuration.corpus_repository } : {}), next_step: next };
  }
  const inspection = await inspector.inspect(root);
  const details = source === "installed" ? await installedDetails(settings, root) : {};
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
    return { ...found, next_step: [found.next_step, fill(settings.messages.status[forward], { program, path: root, ...values })].join(settings.messages.status.separator) };
  }
  if (details === undefined) return state(states.git_unavailable as Exclude<CorpusState, "missing">, base);
  if (update === undefined) return state(states.ready as Exclude<CorpusState, "missing">, base);
  const values = {
    commit: String(details.commit_short), available: update.available_commit === null ? "" : short(settings, update.available_commit),
    last_checked: update.last_checked ?? settings.messages.never_checked,
  };
  return state(states.ready as Exclude<CorpusState, "missing">, base, values, update.update_available ? "update_available" : update.check_due ? "check_due" : "current");
}
