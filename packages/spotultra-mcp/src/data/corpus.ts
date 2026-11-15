import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { realpath, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import type { JsonObject } from "@spotultra/gateway-core";
import { fill } from "../configuration/text.js";
import type { ApplicationConfiguration, CorpusMessage, CorpusSettings, CorpusState, CorpusStatusStep } from "../configuration/types.js";

export interface CorpusInspection {
  readonly valid: boolean;
  readonly operations: number;
  readonly schema_version: string | null;
  readonly value_sources: JsonObject;
  readonly in_kind?: JsonObject;
  readonly capability_gaps?: JsonObject;
  readonly problem?: string;
}

export interface CorpusRevision {
  readonly operations: readonly string[];
  readonly retired: readonly string[];
  readonly schema_version: string | null;
  readonly schema_supported: boolean;
  readonly supported_versions: readonly string[];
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
      if ((error as NodeJS.ErrnoException).code === "ENOENT") { reject(new GitUnavailable(error.message)); return; }
      const output = String(stderr).trim() || error.message;
      if (settings.failure_output.git_missing.some((text) => output.includes(text))) { reject(new GitUnavailable(lastLine(output))); return; }
      reject(new GitFailure(output, error.killed === true && typeof (error as NodeJS.ErrnoException).code !== "string"));
    });
  });
}

function lastLine(output: string): string {
  return output.split("\n").map((line) => line.trim()).filter((line) => line.length > 0).at(-1) ?? output;
}

async function present(path: string): Promise<boolean> {
  return stat(path).then((status) => status.isDirectory(), () => false);
}

function message(settings: CorpusSettings, key: CorpusMessage, values: Values): string {
  return fill(settings.messages[key], values);
}

function refused(settings: CorpusSettings, code: CorpusMessage, values: Values, details: JsonObject = {}): CorpusRefusal {
  return new CorpusRefusal(`corpus_${code}`, message(settings, code, values), details);
}

function unsafe(value: string | undefined): boolean {
  return value !== undefined && (value.startsWith("-") || /[\s\0]/u.test(value));
}

function orEmpty(pending: Promise<string>): Promise<string> {
  return pending.catch((error: unknown) => {
    if (error instanceof GitUnavailable) throw error;
    return "";
  });
}

function short(commit: string): string {
  return commit.slice(0, 12);
}

function readerAt(settings: CorpusSettings, directory: string, commit: string): (path: string) => Promise<string> {
  return (path) => git(settings, ["-C", directory, "show", `${commit}:${path}`]);
}

async function recordCheck(settings: CorpusSettings, directory: string): Promise<void> {
  await git(settings, ["-C", directory, "config", settings.checked_config_key, new Date().toISOString()]);
}

async function compatible(settings: CorpusSettings, inspector: CorpusInspector, directory: string, commit: string, values: Values): Promise<CorpusRevision> {
  const revision = await inspector.revision(readerAt(settings, directory, commit));
  if (revision.schema_version !== null && !revision.schema_supported) {
    throw refused(settings, "schema_unsupported", { ...values, commit: short(commit), version: revision.schema_version, supported: revision.supported_versions.join(", ") },
      { schema_version: revision.schema_version, supported_versions: [...revision.supported_versions] });
  }
  return revision;
}

async function changeBetween(settings: CorpusSettings, inspector: CorpusInspector, directory: string, previous: string, after: CorpusRevision, commit: string): Promise<JsonObject> {
  const before = await inspector.revision(readerAt(settings, directory, previous));
  const paths = (await git(settings, ["-C", directory, "diff", "--name-only", "--no-renames", "-z", previous, commit])).split("\0").filter((path) => path.length > 0);
  const change = inspector.change(before, after, paths);
  const limit = settings.max_listed_changes;
  return {
    operations_before: before.operations.length, operations_after: after.operations.length,
    added: change.added.length, removed: change.removed.length, changed: change.changed.length, retired: change.retired.length,
    examples: { added: change.added.slice(0, limit), removed: change.removed.slice(0, limit), changed: change.changed.slice(0, limit), retired: change.retired.slice(0, limit) },
    schema_version_before: before.schema_version, schema_version_after: after.schema_version,
  };
}

function describeChange(settings: CorpusSettings, changes: JsonObject): string {
  const messages = settings.messages;
  const before = String(changes.schema_version_before ?? messages.unknown_version);
  const after = String(changes.schema_version_after ?? messages.unknown_version);
  const schema = before === after ? fill(messages.schema_same, { version: after }) : fill(messages.schema_changed, { before, after });
  return fill(messages.change_summary, {
    added: String(changes.added), removed: String(changes.removed), changed: String(changes.changed), retired: String(changes.retired),
    operations_before: String(changes.operations_before), operations_after: String(changes.operations_after), schema,
  });
}

function retrieval(settings: CorpusSettings, code: "retrieve_failed" | "fetch_failed" | "check_failed", values: Values, error: unknown): CorpusRefusal {
  if (error instanceof GitUnavailable || !(error instanceof GitFailure)) throw error;
  const reasons = settings.messages.reasons;
  const kind = (["access", "network"] as const).find((name) => settings.failure_output[name].some((text) => error.output.includes(text)));
  const reason = error.timed_out ? fill(reasons.timeout, { seconds: String(Math.round(settings.timeout_ms / 1000)) })
    : kind === undefined ? fill(reasons.other, { output: lastLine(error.output) }) : reasons[kind];
  return refused(settings, code, { ...values, reason }, { reason: error.timed_out ? "timeout" : kind ?? "other", git_output: error.output });
}

async function resolveRef(settings: CorpusSettings, directory: string, values: Values, ref: string | undefined): Promise<{ readonly label: string; readonly commit: string }> {
  if (ref === undefined) {
    const head = await git(settings, ["-C", directory, "symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]).catch(() => "");
    const label = head.startsWith("origin/") ? head.slice("origin/".length) : head;
    if (!label) throw refused(settings, "ref_unknown", { ...values, ref: "HEAD" });
    return { label, commit: await git(settings, ["-C", directory, "rev-parse", "--verify", "--quiet", `refs/remotes/origin/${label}^{commit}`]) };
  }
  for (const candidate of [`refs/remotes/origin/${ref}^{commit}`, `refs/tags/${ref}^{commit}`, `${ref}^{commit}`]) {
    const commit = await git(settings, ["-C", directory, "rev-parse", "--verify", "--quiet", candidate]).catch(() => "");
    if (commit) return { label: ref, commit };
  }
  throw refused(settings, "ref_unknown", { ...values, ref });
}

async function sparse(settings: CorpusSettings, directory: string, paths: readonly string[]): Promise<void> {
  await git(settings, ["-C", directory, "sparse-checkout", "set", "--no-cone", ...paths.map((path) => `/${path}`)]);
}

async function checkout(settings: CorpusSettings, inspector: CorpusInspector, directory: string, commit: string): Promise<void> {
  await git(settings, ["-C", directory, "checkout", "--quiet", "--detach", commit]);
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

async function install(input: CorpusSetupInput, target: string, repository: string, base: Values): Promise<JsonObject> {
  const { settings, inspector } = input;
  const values = { ...base, repository };
  const staging = join(input.data_root, settings.staging_prefix + randomBytes(6).toString("hex"));
  try {
    try { await git(settings, ["clone", "--no-checkout", "--quiet", "--", repository, staging]); }
    catch (error) { throw retrieval(settings, "retrieve_failed", values, error); }
    if (!await git(settings, ["-C", staging, "for-each-ref", "--count=1", "--format=%(refname)", "refs/remotes", "refs/tags"])) throw refused(settings, "empty", values);
    await sparse(settings, staging, [inspector.index_file]);
    const { label, commit } = await resolveRef(settings, staging, values, input.ref);
    const revision = await compatible(settings, inspector, staging, commit, values);
    const problem = await usable(settings, inspector, staging, commit);
    if (problem !== undefined) throw refused(settings, "invalid", { ...values, commit: short(commit), reason: problem });
    await git(settings, ["-C", staging, "config", settings.ref_config_key, label]);
    await recordCheck(settings, staging);
    await rename(staging, target);
    return {
      state: "installed", repository, ref: label, commit, operations: revision.operations.length, schema_version: revision.schema_version,
      message: message(settings, "installed", { ...values, commit: short(commit), operations: String(revision.operations.length), version: revision.schema_version ?? settings.messages.unknown_version }),
    };
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

interface Managed {
  readonly repository: string;
  readonly previous: string;
  readonly blocked?: "local_changes" | "local_commits";
  readonly changes: readonly string[];
}

async function managed(settings: CorpusSettings, target: string, base: Values, explicit?: string): Promise<Managed> {
  const top = await orEmpty(git(settings, ["-C", target, "rev-parse", "--show-toplevel"]));
  if (!top || await realpath(top).catch(() => top) !== await realpath(target)) throw refused(settings, "not_repository", base);
  const origin = await orEmpty(git(settings, ["-C", target, "config", "--get", "remote.origin.url"]));
  if (!origin) throw refused(settings, "not_repository", base);
  const repository = explicit ?? origin;
  if (origin !== repository) throw refused(settings, "foreign_origin", { ...base, repository, origin });
  const changes = (await git(settings, ["-C", target, "status", "--porcelain", "--untracked-files=all"])).split("\n").filter((line) => line.length > 0).map((line) => line.slice(3));
  const previous = await git(settings, ["-C", target, "rev-parse", "HEAD"]);
  if (changes.length) return { repository, previous, blocked: "local_changes", changes };
  if (Number(await git(settings, ["-C", target, "rev-list", "--count", "HEAD", "--not", "--remotes"])) > 0) return { repository, previous, blocked: "local_commits", changes };
  return { repository, previous, changes };
}

function blockedRefusal(settings: CorpusSettings, state: Managed, values: Values): CorpusRefusal {
  if (state.blocked === "local_changes") {
    const files = state.changes.slice(0, settings.max_listed_changes);
    return refused(settings, "local_changes", { ...values, files: files.join(", ") }, { files, changed: state.changes.length });
  }
  return refused(settings, "local_commits", values);
}

async function fetched(settings: CorpusSettings, target: string, values: Values, code: "fetch_failed" | "check_failed", ref: string | undefined): Promise<{ readonly label: string; readonly commit: string }> {
  try { await git(settings, ["-C", target, "fetch", "--quiet", "--tags", "origin"]); }
  catch (error) { throw retrieval(settings, code, values, error); }
  await recordCheck(settings, target);
  const stored = await git(settings, ["-C", target, "config", "--get", settings.ref_config_key]).catch(() => "");
  return resolveRef(settings, target, values, ref ?? (stored || undefined));
}

async function update(input: CorpusSetupInput, target: string, base: Values): Promise<JsonObject> {
  const { settings, inspector } = input;
  const state = await managed(settings, target, base, input.repository_explicit ? input.repository : undefined);
  const values = { ...base, repository: state.repository, commit: short(state.previous) };
  if (state.blocked !== undefined) throw blockedRefusal(settings, state, values);
  const { previous, repository } = state;
  const { label, commit } = await fetched(settings, target, values, "fetch_failed", input.ref);
  if (commit === previous) {
    await git(settings, ["-C", target, "config", settings.ref_config_key, label]);
    return { state: "current", repository, ref: label, commit, message: message(settings, "current", { ...values, commit: short(commit) }) };
  }
  const after = await compatible(settings, inspector, target, commit, values);
  const changes = await changeBetween(settings, inspector, target, previous, after, commit);
  const problem = await usable(settings, inspector, target, commit);
  if (problem !== undefined) {
    await checkout(settings, inspector, target, previous);
    throw refused(settings, "update_invalid", { ...values, commit: short(commit), previous: short(previous), reason: problem });
  }
  await git(settings, ["-C", target, "config", settings.ref_config_key, label]);
  return {
    state: "updated", repository, ref: label, commit, previous, changes,
    message: message(settings, "updated", { ...values, previous: short(previous), commit: short(commit), summary: describeChange(settings, changes) }),
  };
}

function failure(settings: CorpusSettings, error: unknown, base: Values, target: string): JsonObject {
  if (error instanceof GitUnavailable) return { state: "failed", path: target, error: { code: "corpus_git_unavailable", message: message(settings, "git_unavailable", { ...base, reason: error.message }) } };
  if (error instanceof CorpusRefusal) return { state: "failed", path: target, error: { code: error.code, message: error.message, ...error.details } };
  if (error instanceof GitFailure) return { state: "failed", path: target, error: { code: "corpus_git_failed", message: message(settings, "git_failed", { ...base, output: lastLine(error.output) }), git_output: error.output } };
  throw error;
}

function installedTarget(input: CorpusMaintenanceInput): { readonly target?: string; readonly base: Values; readonly reply?: JsonObject } {
  const { configuration, program } = input;
  const settings = configuration.settings.corpus;
  const target = configuration.corpus_root;
  const base: Values = { program, data_root: configuration.data_home ?? settings.messages.placeholder_data_home, path: target ?? "" };
  if (target === undefined || configuration.corpus_source === undefined) return { base, reply: { state: "not_installed", path: null, message: corpusInstallStep(configuration, program) } };
  if (configuration.corpus_source !== "installed") return { base, reply: { state: "not_managed", path: target, message: message(settings, "not_managed", { ...base, source: settings.sources[configuration.corpus_source] }) } };
  return { target, base };
}

export async function checkCorpus(input: CorpusMaintenanceInput): Promise<JsonObject> {
  const settings = input.configuration.settings.corpus;
  const { target, base, reply } = installedTarget(input);
  if (target === undefined) return reply!;
  if (!await present(target)) return { state: "not_installed", path: target, message: corpusInstallStep(input.configuration, input.program) };
  try {
    const state = await managed(settings, target, base);
    const values = { ...base, repository: state.repository, previous: short(state.previous) };
    const { label, commit } = await fetched(settings, target, values, "check_failed", undefined);
    const common = { path: target, repository: state.repository, ref: label, installed: state.previous, available: commit };
    if (commit === state.previous) return { state: "up_to_date", ...common, message: message(settings, "up_to_date", { ...values, ref: label, commit: short(commit) }) };
    const available = { ...values, ref: label, commit: short(commit) };
    let after: CorpusRevision;
    try { after = await compatible(settings, input.inspector, target, commit, available); }
    catch (error) {
      if (!(error instanceof CorpusRefusal)) throw error;
      return { state: "update_available", applicable: false, blocked_by: "schema_unsupported", ...common, ...error.details, message: message(settings, "schema_blocked", { ...available, version: String(error.details.schema_version), supported: (error.details.supported_versions as string[]).join(", ") }) };
    }
    const changes = await changeBetween(settings, input.inspector, target, state.previous, after, commit);
    const summary = describeChange(settings, changes);
    if (state.blocked !== undefined) {
      return { state: "update_available", applicable: false, blocked_by: state.blocked, ...common, changes, message: message(settings, state.blocked === "local_changes" ? "changes_blocked" : "commits_blocked", { ...available, summary }) };
    }
    return { state: "update_available", applicable: true, ...common, changes, message: message(settings, "update_available", { ...available, summary }) };
  } catch (error) {
    return failure(settings, error, base, target);
  }
}

export async function updateCorpus(input: CorpusMaintenanceInput): Promise<JsonObject> {
  const settings = input.configuration.settings.corpus;
  const { target, base, reply } = installedTarget(input);
  if (target === undefined) return reply!;
  if (!await present(target)) return { state: "not_installed", path: target, message: corpusInstallStep(input.configuration, input.program) };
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
  const base: Values = { program: input.program, data_root: input.data_root, path: target };
  try {
    if (unsafe(input.repository) || unsafe(input.ref)) throw refused(settings, "ref_unknown", { ...base, repository: input.repository ?? "", ref: input.ref ?? "" });
    if (await present(target)) {
      if (!input.update) return { state: "left_alone", path: target, message: message(settings, "left_alone", base) };
      return { path: target, ...await update(input, target, base) };
    }
    if (input.repository === undefined) return { state: "not_installed", path: target, message: message(settings, "not_configured", base) };
    return { path: target, ...await install(input, target, input.repository, base) };
  } catch (error) {
    return failure(settings, error, base, target);
  }
}

async function localRef(settings: CorpusSettings, root: string, ref: string): Promise<string | undefined> {
  for (const candidate of [`refs/remotes/origin/${ref}^{commit}`, `refs/tags/${ref}^{commit}`]) {
    const commit = await git(settings, ["-C", root, "rev-parse", "--verify", "--quiet", candidate]).catch(() => "");
    if (commit) return commit;
  }
  return undefined;
}

async function installedDetails(settings: CorpusSettings, root: string): Promise<JsonObject | undefined> {
  try {
    const commit = await git(settings, ["-C", root, "rev-parse", "HEAD"]);
    const [date, ref, origin, changes, checked] = await Promise.all([
      git(settings, ["-C", root, "log", "-1", "--format=%cI"]),
      git(settings, ["-C", root, "config", "--get", settings.ref_config_key]).catch(() => ""),
      git(settings, ["-C", root, "config", "--get", "remote.origin.url"]).catch(() => ""),
      git(settings, ["-C", root, "status", "--porcelain", "--untracked-files=all"]),
      git(settings, ["-C", root, "config", "--get", settings.checked_config_key]).catch(() => ""),
    ]);
    const available = ref ? await localRef(settings, root, ref) : undefined;
    const age = checked ? Date.now() - Date.parse(checked) : Number.POSITIVE_INFINITY;
    return {
      repository: origin || null, ref: ref || null, commit, commit_short: short(commit), commit_date: date, local_changes: changes.length > 0,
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
    program, path: configuration.corpus_root ?? "", repository: configuration.corpus_repository ?? "", data_root: configuration.data_home ?? messages.placeholder_data_home,
  });
}

export async function corpusCommit(configuration: ApplicationConfiguration): Promise<string | null> {
  if (configuration.corpus_root === undefined || configuration.corpus_source !== "installed" || !await present(configuration.corpus_root)) return null;
  return git(configuration.settings.corpus, ["-C", configuration.corpus_root, "rev-parse", "HEAD"]).catch(() => null);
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
    return { state: "missing", root: root ?? null, source: label, ...(source === "installed" && configuration.corpus_repository !== undefined ? { repository: configuration.corpus_repository } : {}), next_step: next };
  }
  const inspection = await inspector.inspect(root);
  const details = source === "installed" ? await installedDetails(settings, root) : {};
  const base: JsonObject = {
    operations: inspection.operations, schema_version: inspection.schema_version, value_sources: inspection.value_sources,
    ...(inspection.in_kind === undefined ? {} : { in_kind: inspection.in_kind }),
    ...(inspection.capability_gaps === undefined ? {} : { capability_gaps: inspection.capability_gaps }),
    ...(details === undefined ? {} : details),
  };
  if (!inspection.valid) return state("invalid", base, { reason: inspection.problem ?? "" });
  if (details === undefined) return state("git_unavailable", base);
  const update = details.update as { readonly last_checked: string | null; readonly available_commit: string | null; readonly update_available: boolean; readonly check_due: boolean } | undefined;
  if (update === undefined) return state("ready", base);
  const values = {
    commit: String(details.commit_short), available: update.available_commit === null ? "" : short(update.available_commit),
    last_checked: update.last_checked ?? settings.messages.never_checked,
  };
  return state("ready", base, values, update.update_available ? "update_available" : update.check_due ? "check_due" : "current");
}
