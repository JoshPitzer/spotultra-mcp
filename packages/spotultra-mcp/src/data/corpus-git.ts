import { execFile } from "node:child_process";
import { realpath } from "node:fs/promises";
import { fill } from "../configuration/text.js";
import { configurationConfig } from "../configuration/config.js";
import type { CorpusSettings } from "../configuration/types.js";
import { dataConfig } from "./config.js";
import { classifyGitFailure, GitFailure, GitUnavailable } from "./corpus-errors.js";
import type { CorpusRefResolution, CorpusRepository, CorpusRepositoryState, CorpusRepositoryStatus } from "./corpus-types.js";

const { corpus: corpusCodes, git: gitArguments } = dataConfig;
const unsafeValue = new RegExp(gitArguments.unsafe_value.source, gitArguments.unsafe_value.flags);
const directoryOption = gitArguments.directory_option;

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
      const timedOut = error.killed === true && typeof (error as NodeJS.ErrnoException).code !== "string";
      const reason = classifyGitFailure(settings, output, timedOut);
      reject(new GitFailure(output, timedOut, reason));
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

function unsafe(value: string | undefined): boolean {
  return value !== undefined && (value.startsWith(gitArguments.option_prefix) || unsafeValue.test(value));
}

function orEmpty(pending: Promise<string>): Promise<string> {
  return pending.catch((error: unknown) => {
    if (error instanceof GitUnavailable) throw error;
    return "";
  });
}

function readerAt(settings: CorpusSettings, directory: string, commit: string): (path: string) => Promise<string> {
  return (path) => git(settings, [directoryOption, directory, gitArguments.show, `${commit}${gitArguments.object_separator}${path}`]);
}

async function recordCheck(settings: CorpusSettings, directory: string): Promise<void> {
  await git(settings, [directoryOption, directory, gitArguments.config, settings.checked_config_key, new Date().toISOString()]);
}

async function resolveRef(settings: CorpusSettings, directory: string, ref: string | undefined): Promise<CorpusRefResolution> {
  if (ref === undefined) {
    const head = await git(settings, [directoryOption, directory, ...gitArguments.origin_head]).catch(() => "");
    const label = head.startsWith(gitArguments.origin_prefix) ? head.slice(gitArguments.origin_prefix.length) : head;
    if (!label) return { found: false, label: gitArguments.head };
    return { found: true, reference: { label, commit: await git(settings, [directoryOption, directory, ...gitArguments.verify, `${gitArguments.remote_ref_prefix}${label}${gitArguments.commit_suffix}`]) } };
  }
  for (const candidate of [`${gitArguments.remote_ref_prefix}${ref}${gitArguments.commit_suffix}`, `${gitArguments.tag_ref_prefix}${ref}${gitArguments.commit_suffix}`, `${ref}${gitArguments.commit_suffix}`]) {
    const commit = await git(settings, [directoryOption, directory, ...gitArguments.verify, candidate]).catch(() => "");
    if (commit) return { found: true, reference: { label: ref, commit } };
  }
  return { found: false, label: ref };
}

async function sparse(settings: CorpusSettings, directory: string, paths: readonly string[]): Promise<void> {
  await git(settings, [directoryOption, directory, ...gitArguments.sparse, ...paths.map((path) => `${gitArguments.sparse_root}${path}`)]);
}

async function managed(settings: CorpusSettings, target: string, explicit?: string): Promise<CorpusRepositoryState> {
  const top = await orEmpty(git(settings, [directoryOption, target, ...gitArguments.top_level]));
  if (!top || await realpath(top).catch(() => top) !== await realpath(target)) return { kind: "not_repository" };
  const origin = await orEmpty(git(settings, [directoryOption, target, gitArguments.config, gitArguments.config_get, gitArguments.origin_url]));
  if (!origin) return { kind: "not_repository" };
  const repository = explicit ?? origin;
  if (origin !== repository) return { kind: "foreign_origin", repository, origin };
  const changes = (await git(settings, [directoryOption, target, ...gitArguments.status])).split(gitArguments.line_separator).filter((line) => line.length > 0).map((line) => line.slice(gitArguments.status_prefix_chars));
  const previous = await git(settings, [directoryOption, target, ...gitArguments.head_commit]);
  if (changes.length) return { kind: "managed", state: { repository, previous, blocked: corpusCodes.blocked.local_changes as "local_changes", changes } };
  if (Number(await git(settings, [directoryOption, target, ...gitArguments.unpushed_count])) > 0) return { kind: "managed", state: { repository, previous, blocked: corpusCodes.blocked.local_commits as "local_commits", changes } };
  return { kind: "managed", state: { repository, previous, changes } };
}

async function localRef(settings: CorpusSettings, root: string, ref: string): Promise<string | undefined> {
  for (const candidate of [`${gitArguments.remote_ref_prefix}${ref}${gitArguments.commit_suffix}`, `${gitArguments.tag_ref_prefix}${ref}${gitArguments.commit_suffix}`]) {
    const commit = await git(settings, [directoryOption, root, ...gitArguments.verify, candidate]).catch(() => "");
    if (commit) return commit;
  }
  return undefined;
}

async function installedDetails(settings: CorpusSettings, root: string): Promise<CorpusRepositoryStatus> {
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
    return { kind: "available", details: { commit, date, ref, origin, changes, checked, available } };
  } catch (error) {
    if (error instanceof GitUnavailable) return { kind: "unavailable" };
    return { kind: "unreadable" };
  }
}

export function createGitCorpusRepository(settings: CorpusSettings): CorpusRepository {
  return {
    unsafe,
    async clone(repository, directory) { await remoteGit(settings, repository, [...gitArguments.clone, repository, directory]); },
    async hasRefs(directory) { return Boolean(await git(settings, [directoryOption, directory, ...gitArguments.any_ref])); },
    resolveRef: (directory, ref) => resolveRef(settings, directory, ref),
    sparse: (directory, paths) => sparse(settings, directory, paths),
    async checkout(directory, commit) { await git(settings, [directoryOption, directory, ...gitArguments.checkout, commit]); },
    readerAt: (directory, commit) => readerAt(settings, directory, commit),
    recordCheck: (directory) => recordCheck(settings, directory),
    async storeRef(directory, label) { await git(settings, [directoryOption, directory, gitArguments.config, settings.ref_config_key, label]); },
    storedRef: (directory) => git(settings, [directoryOption, directory, gitArguments.config, gitArguments.config_get, settings.ref_config_key]).catch(() => ""),
    async fetch(directory, repository) { await remoteGit(settings, repository, [directoryOption, directory, ...gitArguments.fetch]); },
    async changedPaths(directory, previous, commit) {
      return (await git(settings, [directoryOption, directory, ...gitArguments.changed_paths, previous, commit])).split(gitArguments.path_separator).filter((path) => path.length > 0);
    },
    managed: (target, explicit) => managed(settings, target, explicit),
    installedDetails: (root) => installedDetails(settings, root),
    commit: (root) => git(settings, [directoryOption, root, ...gitArguments.head_commit]),
  };
}
