import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, rename, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { GatewayError } from "@spotultra/gateway-core";
import { configurationConfig } from "../configuration/config.js";
import { writePrivateJson } from "../configuration/files.js";
import { dataConfig } from "./config.js";

const files = configurationConfig.files;
const settings = dataConfig.user_access;
const identityPattern = new RegExp(settings.identity.pattern, settings.identity.pattern_flags);

function unprotected(): GatewayError {
  return new GatewayError(settings.unprotected.code, settings.unprotected.message);
}

function systemTool(name: string): string {
  const root = process.env[settings.system_root_variable];
  if (root === undefined || root === "") throw unprotected();
  return join(root, settings.system_directory, name);
}

function run(command: string, args: readonly string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(systemTool(command), [...args], { windowsHide: true, timeout: settings.timeout_ms, encoding: files.text_encoding as BufferEncoding }, (error, stdout) => {
      if (error) reject(unprotected());
      else resolve(String(stdout));
    });
  });
}

async function currentUser(): Promise<string> {
  const match = identityPattern.exec(await run(settings.identity.command, settings.identity.arguments));
  if (match === null) throw unprotected();
  return match[0];
}

async function restrict(path: string, user: string, rights: string): Promise<void> {
  await run(settings.access.command, [path, ...settings.access.arguments, settings.access.principal_prefix + user + rights]);
}

async function writeWindowsJson(path: string, value: unknown): Promise<void> {
  const user = await currentUser();
  const staging = [path, randomUUID(), files.pending_suffix].join(files.name_separator);
  const staged = join(staging, basename(path));
  await mkdir(dirname(path), { recursive: true, mode: files.private_directory_mode });
  await mkdir(staging, { mode: files.private_directory_mode });
  try {
    await restrict(staging, user, settings.access.folder_rights);
    await writePrivateJson(staged, value);
    await restrict(staged, user, settings.access.file_rights);
    await rename(staged, path);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

export async function writeUserOnlyJson(path: string, value: unknown): Promise<void> {
  if (process.platform === settings.windows_platform) await writeWindowsJson(path, value);
  else await writePrivateJson(path, value);
}
