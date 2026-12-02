import { lstat, mkdir, readFile, readdir, rm, rmdir, writeFile } from "node:fs/promises";
import { dirname, join, sep } from "node:path";
import { configurationConfig } from "../configuration/config.js";
import { dataConfig } from "./config.js";
import { alive } from "./process.js";

const files = configurationConfig.files;
const settings = dataConfig.spool;
const textEncoding = files.text_encoding as BufferEncoding;

function privateOrUncheckedMode(mode: number, expected: number): boolean {
  return process.platform === settings.windows_platform || (mode & files.permission_bits) === expected;
}

async function privateDirectory(path: string): Promise<boolean> {
  const info = await lstat(path).catch(() => undefined);
  return info !== undefined && info.isDirectory() && (process.getuid === undefined || info.uid === process.getuid()) && privateOrUncheckedMode(info.mode, files.private_directory_mode);
}

function marker(folder: string): string {
  return folder.endsWith(sep + settings.held_directory)
    ? dirname(folder) + settings.identity_suffix + files.name_separator + settings.held_directory
    : folder + settings.identity_suffix;
}

export async function directoryIdentity(folder: string): Promise<string> {
  const info = await lstat(folder, { bigint: true });
  return JSON.stringify([String(info.dev), String(info.ino)]);
}

export async function spoolDirectory(folder: string, expectedIdentity?: string): Promise<boolean> {
  if (!await lstat(dirname(dirname(folder))).then((info) => info.isDirectory(), () => false)) return false;
  if (!await privateDirectory(dirname(folder)) || !await privateDirectory(folder)) return false;
  const file = marker(folder);
  const identity = await lstat(file).catch(() => undefined);
  if (!identity?.isFile() || (process.getuid !== undefined && identity.uid !== process.getuid()) || !privateOrUncheckedMode(identity.mode, files.private_file_mode)) return false;
  const expected = await directoryIdentity(folder);
  if (expectedIdentity !== undefined && expected !== expectedIdentity) return false;
  return identity.size === Buffer.byteLength(expected) && await readFile(file, textEncoding) === expected;
}

export async function openDirectory(folder: string): Promise<boolean> {
  const parent = dirname(folder);
  if (!await lstat(dirname(parent)).then((info) => info.isDirectory(), () => false)) return false;
  await mkdir(parent, { mode: files.private_directory_mode }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== settings.exists_code) throw error;
  });
  if (!await privateDirectory(parent)) return false;
  try { await mkdir(folder, { mode: files.private_directory_mode }); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === settings.exists_code) return spoolDirectory(folder);
    throw error;
  }
  await writeFile(marker(folder), await directoryIdentity(folder), { mode: files.private_file_mode, flag: files.write_flag });
  return spoolDirectory(folder);
}

export async function cleanDirectory(folder: string): Promise<void> {
  if (!await spoolDirectory(folder)) return;
  const held = join(folder, settings.held_directory);
  const cleanFiles = async (path: string, pattern: RegExp): Promise<void> => {
    for (const file of await readdir(path, { withFileTypes: true })) {
      if (file.isFile() && pattern.test(file.name)) await rm(join(path, file.name), { force: true });
    }
  };
  await cleanFiles(folder, new RegExp(settings.ingress_name));
  if (await spoolDirectory(held)) {
    await cleanFiles(held, new RegExp(settings.ingress_name));
    if (await rmdir(held).then(() => true, () => false)) await rm(marker(held), { force: true });
  }
  if (await rmdir(folder).then(() => true, () => false)) await rm(marker(folder), { force: true });
}

export async function sweepSpool(folder: string): Promise<void> {
  const parent = dirname(folder);
  if (!await privateDirectory(parent)) return;
  for (const name of await readdir(parent)) {
    const pid = Number(name);
    if (Number.isSafeInteger(pid) && pid > 0 && String(pid) === name && pid !== process.pid && !alive(pid)) await cleanDirectory(join(parent, name));
  }
}
