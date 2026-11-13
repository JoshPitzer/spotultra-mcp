import { chmod, lstat, mkdir, realpath, stat } from "node:fs/promises";
import { basename, isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import { GatewayError } from "@spotultra/gateway-core";

export interface DataLayoutSettings {
  readonly directory: string;
  readonly user_directory: string;
  readonly servers_directory: string;
  readonly downloads_directory: string;
}

export interface DataSetupReport {
  readonly data_root: string;
  readonly downloads: string;
  readonly state: "ready";
  readonly created: boolean;
  readonly servers: readonly string[];
}

export interface ServerDataPaths {
  readonly user: string;
  readonly downloads: string;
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
  const names = [settings.directory, settings.user_directory, settings.servers_directory, settings.downloads_directory];
  if (!names.every(segment) || settings.user_directory === settings.downloads_directory) {
    refuse("data_configuration_invalid", "The data-directory layout is invalid.");
  }
}

function absolute(value: string): string {
  if (!isAbsolute(value) || value.trim() !== value || resolve(value) === parse(value).root) {
    refuse("data_path_invalid", "A data-directory path must be an explicit absolute directory.");
  }
  return resolve(value);
}

function nested(parent: string, child: string): boolean {
  const path = relative(parent, child);
  return path === "" || (path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path));
}

export function dataRootFor(chosen: string, settings: DataLayoutSettings): string {
  const path = resolve(chosen);
  return basename(path) === settings.directory ? path : join(path, settings.directory);
}

export function dataHomeRequired(settings: DataLayoutSettings): GatewayError {
  return new GatewayError("data_home_required", `Choose where ${settings.directory} lives: run spotultra-mcp setup --data-home <path>. Setup creates ${settings.directory} inside <path> (or uses <path> itself when it is already named ${settings.directory}) and remembers the choice for later launches.`);
}

export function serverDataPaths(root: string, id: string, settings: DataLayoutSettings): ServerDataPaths {
  checkSettings(settings);
  const directory = absolute(root);
  if (!serverId(id)) refuse("data_namespace_invalid", "A server data namespace is invalid.");
  return {
    user: join(directory, settings.user_directory, settings.servers_directory, id),
    downloads: join(directory, settings.downloads_directory),
  };
}

export async function availableDataPaths(root: string | undefined, id: string, settings: DataLayoutSettings): Promise<ServerDataPaths | undefined> {
  if (root === undefined) return undefined;
  const paths = serverDataPaths(root, id, settings);
  try { return (await stat(root)).isDirectory() ? paths : undefined; }
  catch (error) { if (errorCode(error, "ENOENT")) return undefined; throw error; }
}

async function directoryPath(path: string, privateRoot?: string): Promise<void> {
  const resolved = absolute(path);
  const root = parse(resolved).root;
  let current = root;
  for (const part of relative(root, resolved).split(sep)) {
    current = join(current, part);
    let status;
    try {
      status = await lstat(current);
    } catch (error) {
      if (!errorCode(error, "ENOENT")) throw error;
      try { await mkdir(current, { mode: 0o700 }); } catch (createError) { if (!errorCode(createError, "EEXIST")) throw createError; }
      status = await lstat(current);
    }
    if (!status.isDirectory() || status.isSymbolicLink()) refuse("data_path_unsafe", "A data path contains a symbolic link or a non-directory component.");
    if (privateRoot !== undefined && nested(privateRoot, current)) await chmod(current, 0o700);
  }
  if (await realpath(resolved) !== resolved) refuse("data_path_unsafe", "A data path is not its canonical directory.");
}

export async function setupDataDirectory(input: { readonly root: string; readonly settings: DataLayoutSettings; readonly servers: readonly string[] }): Promise<DataSetupReport> {
  checkSettings(input.settings);
  const root = absolute(input.root);
  const paths = input.servers.map((id) => serverDataPaths(root, id, input.settings));
  const downloads = join(root, input.settings.downloads_directory);
  let created = false;
  try { await lstat(root); } catch (error) { if (!errorCode(error, "ENOENT")) throw error; created = true; }
  try {
    await directoryPath(root, root);
    for (const server of paths) await directoryPath(server.user, root);
    await directoryPath(downloads, root);
  } catch (error) {
    if (error instanceof GatewayError) throw error;
    refuse("data_setup_failed", "The data directory could not be provisioned safely.");
  }
  return { data_root: root, downloads, state: "ready", created, servers: [...input.servers].sort() };
}
