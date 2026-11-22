import { access, constants, lstat, mkdir, readlink, realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, parse, resolve } from "node:path";
import { GatewayError } from "@spotultra/gateway-core";
import { fill } from "../configuration/text.js";
import type { DataMessages } from "../configuration/types.js";

export interface DataLayoutSettings {
  readonly directory: string;
  readonly user_directory: string;
  readonly servers_directory: string;
  readonly downloads_directory: string;
  readonly files_directory: string;
  readonly corpus_directory: string;
  readonly catalog_directory: string;
  readonly runs_directory: string;
  readonly tenant_file: string;
  readonly tenant_key: string;
}

export interface DataSetupReport {
  readonly data_root: string;
  readonly downloads: string;
  readonly files: string;
  readonly state: "ready";
  readonly created: boolean;
  readonly servers: readonly string[];
}

export interface ServerDataPaths {
  readonly user: string;
  readonly downloads: string;
  readonly server_downloads: string;
  readonly files: string;
  readonly catalog: string;
  readonly runs: string;
}

function refuse(code: string, message: string): never {
  throw new GatewayError(code, message);
}

function errorCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

function segment(value: unknown): value is string {
  return typeof value === "string" && value.length <= 128 && /^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(value) && value !== "." && value !== "..";
}

function serverId(value: unknown): value is string {
  return typeof value === "string" && value.length <= 64 && /^[a-z0-9][a-z0-9-]*$/u.test(value);
}

function checkSettings(settings: DataLayoutSettings): void {
  const names = [settings.directory, settings.user_directory, settings.servers_directory, settings.downloads_directory, settings.files_directory, settings.catalog_directory, settings.runs_directory];
  const top = [settings.user_directory, settings.downloads_directory, settings.files_directory, settings.corpus_directory, settings.catalog_directory, settings.runs_directory];
  const corpus = typeof settings.corpus_directory === "string" && /^_?[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(settings.corpus_directory);
  if (!names.every(segment) || !corpus || new Set(top).size !== top.length) {
    refuse("data_configuration_invalid", "The data-directory layout is invalid.");
  }
}

function absolute(value: string): string {
  if (!isAbsolute(value) || value.trim() !== value || resolve(value) === parse(value).root) {
    refuse("data_path_invalid", "A data-directory path must be an explicit absolute directory.");
  }
  return resolve(value);
}

export function dataRootFor(chosen: string, settings: DataLayoutSettings): string {
  const path = resolve(chosen);
  return basename(path) === settings.directory ? path : join(path, settings.directory);
}

export function dataHomeRequired(messages: DataMessages): GatewayError {
  return new GatewayError("data_home_required", messages.home_required);
}

export function serverDataPaths(root: string, id: string, settings: DataLayoutSettings): ServerDataPaths {
  checkSettings(settings);
  const directory = absolute(root);
  if (!serverId(id)) refuse("data_namespace_invalid", "A server data namespace is invalid.");
  return {
    user: join(directory, settings.user_directory, settings.servers_directory, id),
    downloads: join(directory, settings.downloads_directory),
    server_downloads: join(directory, settings.downloads_directory, id),
    files: join(directory, settings.files_directory),
    catalog: join(directory, settings.catalog_directory),
    runs: join(directory, settings.runs_directory, id),
  };
}

export async function availableDataPaths(root: string | undefined, id: string, settings: DataLayoutSettings): Promise<ServerDataPaths | undefined> {
  if (root === undefined) return undefined;
  const paths = serverDataPaths(root, id, settings);
  try { return (await stat(root)).isDirectory() ? paths : undefined; }
  catch (error) { if (errorCode(error, "ENOENT")) return undefined; throw error; }
}

async function existingEntry(path: string): Promise<string> {
  let current = path;
  while (true) {
    try {
      await lstat(current);
      return current;
    } catch {
      const parent = dirname(current);
      if (parent === current) return current;
      current = parent;
    }
  }
}

async function failure(error: unknown, path: string, messages: DataMessages, source: string): Promise<GatewayError> {
  const code = error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : "";
  if (code === "ENOTDIR" || code === "EEXIST") {
    const entry = await existingEntry(path);
    const target = await readlink(entry).then((link) => resolve(dirname(entry), link), () => undefined);
    if (target !== undefined && !(await stat(entry).then(() => true, () => false))) {
      return new GatewayError("data_path_broken_link", fill(messages.broken_link, { path: entry, target, source }));
    }
    return new GatewayError("data_path_not_directory", fill(messages.not_directory, { path: entry, source }));
  }
  const failed = error instanceof Error && "path" in error && typeof error.path === "string" ? error.path : path;
  return new GatewayError("data_setup_failed", fill(messages.failed, { path: failed, reason: messages.reasons[code] ?? (code || String(error)) }));
}

async function directory(path: string, messages: DataMessages, source: string): Promise<string> {
  try {
    await mkdir(path, { recursive: true, mode: 0o700 });
    await access(path, constants.W_OK);
    return await realpath(path);
  } catch (error) {
    throw await failure(error, path, messages, source);
  }
}

export async function setupDataDirectory(input: { readonly root: string; readonly source: string; readonly settings: DataLayoutSettings; readonly messages: DataMessages; readonly servers: readonly string[] }): Promise<DataSetupReport> {
  checkSettings(input.settings);
  const requested = absolute(input.root);
  for (const id of input.servers) serverDataPaths(requested, id, input.settings);
  const created = !(await stat(requested).then((status) => status.isDirectory(), () => false));
  const root = await directory(requested, input.messages, input.source);
  const paths = input.servers.map((id) => serverDataPaths(root, id, input.settings));
  const downloads = join(root, input.settings.downloads_directory);
  const files = join(root, input.settings.files_directory);
  const catalog = join(root, input.settings.catalog_directory);
  const runs = join(root, input.settings.runs_directory);
  for (const path of [...paths.map((server) => server.user), downloads, files, catalog, runs]) await directory(path, input.messages, input.source);
  return { data_root: root, downloads, files, state: "ready", created, servers: [...input.servers].sort() };
}
