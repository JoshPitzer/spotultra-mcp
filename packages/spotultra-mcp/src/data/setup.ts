import { access, constants, lstat, mkdir, readlink, realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, parse, resolve } from "node:path";
import { GatewayError } from "@spotultra/gateway-core";
import { fill } from "../configuration/text.js";
import { configurationConfig } from "../configuration/config.js";
import type { DataMessages } from "../configuration/types.js";
import { dataConfig } from "./config.js";

const { errors, setup } = dataConfig;
const fileSettings = configurationConfig.files;
const segmentPattern = new RegExp(setup.segment.pattern.source, setup.segment.pattern.flags);
const serverIdPattern = new RegExp(setup.server_id.pattern.source, setup.server_id.pattern.flags);
const corpusDirectoryPattern = new RegExp(setup.corpus_directory_pattern.source, setup.corpus_directory_pattern.flags);

export interface DataLayoutSettings {
  readonly directory: string;
  readonly user_directory: string;
  readonly servers_directory: string;
  readonly downloads_directory: string;
  readonly files_directory: string;
  readonly corpus_directory: string;
  readonly catalog_directory: string;
  readonly runs_directory: string;
  readonly endpoints_directory: string;
  readonly spool_directory: string;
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
  readonly spool: string;
}

function refuse(code: string, message: string): never {
  throw new GatewayError(code, message);
}

function errorCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

function segment(value: unknown): value is string {
  return typeof value === "string" && value.length <= setup.segment.max_chars && segmentPattern.test(value) && value !== fileSettings.current_segment && value !== fileSettings.parent_segment;
}

function serverId(value: unknown): value is string {
  return typeof value === "string" && value.length <= setup.server_id.max_chars && serverIdPattern.test(value);
}

function checkSettings(settings: DataLayoutSettings): void {
  const names = [settings.directory, settings.user_directory, settings.servers_directory, settings.downloads_directory, settings.files_directory, settings.catalog_directory, settings.runs_directory, settings.endpoints_directory, settings.spool_directory];
  const top = [settings.user_directory, settings.downloads_directory, settings.files_directory, settings.corpus_directory, settings.catalog_directory, settings.runs_directory, settings.endpoints_directory, settings.spool_directory];
  const corpus = typeof settings.corpus_directory === "string" && corpusDirectoryPattern.test(settings.corpus_directory);
  if (!names.every(segment) || !corpus || new Set(top).size !== top.length) {
    refuse(errors.layout_invalid.code, errors.layout_invalid.message);
  }
}

function absolute(value: string): string {
  if (!isAbsolute(value) || value.trim() !== value || resolve(value) === parse(value).root) {
    refuse(errors.path_invalid.code, errors.path_invalid.message);
  }
  return resolve(value);
}

export function dataRootFor(chosen: string, settings: DataLayoutSettings): string {
  const path = resolve(chosen);
  return basename(path) === settings.directory ? path : join(path, settings.directory);
}

export function dataHomeRequired(messages: DataMessages): GatewayError {
  return new GatewayError(errors.codes.home_required, messages.home_required);
}

export function spoolFolder(root: string, settings: DataLayoutSettings): string {
  return join(absolute(root), settings.spool_directory, String(process.pid));
}

export function serverDataPaths(root: string, id: string, settings: DataLayoutSettings): ServerDataPaths {
  checkSettings(settings);
  const directory = absolute(root);
  if (!serverId(id)) refuse(errors.namespace_invalid.code, errors.namespace_invalid.message);
  return {
    user: join(directory, settings.user_directory, settings.servers_directory, id),
    downloads: join(directory, settings.downloads_directory),
    server_downloads: join(directory, settings.downloads_directory, id),
    files: join(directory, settings.files_directory),
    catalog: join(directory, settings.catalog_directory),
    runs: join(directory, settings.runs_directory, id),
    spool: spoolFolder(directory, settings),
  };
}

export async function availableDataPaths(root: string | undefined, id: string, settings: DataLayoutSettings): Promise<ServerDataPaths | undefined> {
  if (root === undefined) return undefined;
  const paths = serverDataPaths(root, id, settings);
  try { return (await stat(root)).isDirectory() ? paths : undefined; }
  catch (error) { if (errorCode(error, fileSettings.missing_error)) return undefined; throw error; }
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
  if (setup.entry_in_the_way_errors.includes(code)) {
    const entry = await existingEntry(path);
    const target = await readlink(entry).then((link) => resolve(dirname(entry), link), () => undefined);
    if (target !== undefined && !(await stat(entry).then(() => true, () => false))) {
      return new GatewayError(errors.codes.broken_link, fill(messages.broken_link, { path: entry, target, source }));
    }
    return new GatewayError(errors.codes.not_directory, fill(messages.not_directory, { path: entry, source }));
  }
  const failed = error instanceof Error && "path" in error && typeof error.path === "string" ? error.path : path;
  return new GatewayError(errors.codes.setup_failed, fill(messages.failed, { path: failed, reason: messages.reasons[code] ?? (code || String(error)) }));
}

async function directory(path: string, messages: DataMessages, source: string): Promise<string> {
  try {
    await mkdir(path, { recursive: true, mode: fileSettings.private_directory_mode });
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
  return { data_root: root, downloads, files, state: dataConfig.status.states.ready as DataSetupReport["state"], created, servers: [...input.servers].sort() };
}
