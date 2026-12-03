import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open, realpath, rm, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import { GatewayError, isObject } from "@spotultra/gateway-core";
import config from "../../config/data/cli-discovery.json" with { type: "json" };
import { missing, writePrivateJson } from "../configuration/files.js";
import { fill } from "../configuration/text.js";
import type { ApplicationConfiguration } from "../configuration/types.js";

const run = promisify(execFile);
const summaryPattern = new RegExp(config.summary_pattern, config.pattern_flags);
const versionPattern = new RegExp(config.version_pattern, config.pattern_flags);

interface CliReceipt {
  readonly schema_version: number;
  readonly profile_path: string;
  readonly launcher: string;
  readonly interpreter: string;
  readonly descriptor_path: string;
}

interface CliDescriptor {
  readonly version: string;
  readonly capability_summary: string;
}

export interface RegisteredCli extends CliDescriptor {
  readonly launcher: string;
}

type RegistrationState =
  | { readonly state: "registered"; readonly cli: RegisteredCli }
  | { readonly state: "unregistered" | "stale" };

function reject(error: { readonly code: string; readonly message: string }): never {
  throw new GatewayError(error.code, error.message);
}

function receiptPath(configuration: ApplicationConfiguration): string {
  const scope = createHash(config.scope_hash).update(configuration.profile_path).digest(config.scope_encoding as BufferEncoding);
  return join(configuration.home, config.receipt_directory, scope + config.receipt_suffix);
}

async function boundedJson(path: string): Promise<unknown> {
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > config.max_bytes) reject(config.errors.json_invalid);
    const buffer = Buffer.alloc(config.max_bytes + 1);
    const { bytesRead } = await file.read(buffer, 0, buffer.byteLength, 0);
    if (bytesRead !== info.size) reject(config.errors.json_invalid);
    return JSON.parse(new TextDecoder(config.descriptor_encoding, { fatal: true }).decode(buffer.subarray(0, bytesRead))) as unknown;
  } finally {
    await file.close();
  }
}

function absolute(value: unknown): value is string {
  return typeof value === "string" && isAbsolute(value);
}

function packagedDescriptor(value: unknown): value is string {
  return absolute(value) && basename(value) === config.descriptor_file &&
    basename(dirname(value)) === config.descriptor_directory && basename(dirname(dirname(value))) === config.package;
}

function supportedIdentity(value: Record<string, unknown>): boolean {
  return value.schema_version === config.schema_version && value.package === config.package;
}

function readReceipt(value: unknown): CliReceipt | undefined {
  if (!isObject(value) || value.schema_version !== config.schema_version ||
      !absolute(value.profile_path) ||
      !absolute(value.launcher) || !absolute(value.interpreter) || !packagedDescriptor(value.descriptor_path)) return undefined;
  return {
    schema_version: config.schema_version, profile_path: value.profile_path,
    launcher: value.launcher, interpreter: value.interpreter, descriptor_path: value.descriptor_path,
  };
}

function readDescriptor(value: unknown): CliDescriptor | undefined {
  if (!isObject(value) || !supportedIdentity(value) || typeof value.version !== "string" || !versionPattern.test(value.version) ||
      typeof value.capability_summary !== "string" || value.capability_summary.length > config.max_summary_chars ||
      !summaryPattern.test(value.capability_summary)) return undefined;
  return { version: value.version, capability_summary: value.capability_summary };
}

async function executable(path: string): Promise<boolean> {
  return stat(path).then((info) => info.isFile() &&
    (process.platform === config.windows_platform || (info.mode & config.execute_mode_mask) !== 0), () => false);
}

async function resolveReceipt(receipt: CliReceipt): Promise<RegisteredCli | undefined> {
  const [launcher, interpreter, descriptor] = await Promise.all([
    executable(receipt.launcher),
    executable(receipt.interpreter),
    boundedJson(receipt.descriptor_path).then(readDescriptor, () => undefined),
  ]);
  if (!launcher || !interpreter || descriptor === undefined) return undefined;
  return { launcher: receipt.launcher, ...descriptor };
}

export async function cliRegistration(configuration: ApplicationConfiguration): Promise<RegistrationState> {
  let value: unknown;
  try {
    value = await boundedJson(receiptPath(configuration));
  } catch (error) {
    return { state: missing(error) ? "unregistered" : "stale" };
  }
  const receipt = readReceipt(value);
  if (receipt === undefined || receipt.profile_path !== configuration.profile_path) return { state: "stale" };
  const cli = await resolveReceipt(receipt);
  return cli === undefined ? { state: "stale" } : { state: "registered", cli };
}

export async function registerCli(configuration: ApplicationConfiguration, requested: string | undefined): Promise<RegisteredCli> {
  if (!absolute(requested)) reject(config.errors.launcher_invalid);
  const launcher = await realpath(requested).catch(() => reject(config.errors.launcher_invalid));
  if (!await executable(launcher)) reject(config.errors.launcher_invalid);

  let value: unknown;
  try {
    const { stdout } = await run(launcher, [config.command], {
      timeout: config.registration_timeout_ms, maxBuffer: config.max_bytes, windowsHide: true,
    });
    value = JSON.parse(stdout) as unknown;
  } catch {
    reject(config.errors.discovery_failed);
  }
  if (!isObject(value) || !supportedIdentity(value) || !absolute(value.interpreter) || !packagedDescriptor(value.descriptor_path)) reject(config.errors.discovery_failed);
  const receipt: CliReceipt = {
    schema_version: config.schema_version, profile_path: configuration.profile_path,
    launcher, interpreter: value.interpreter, descriptor_path: value.descriptor_path,
  };
  const cli = await resolveReceipt(receipt);
  if (cli === undefined) reject(config.errors.record_unavailable);
  await writePrivateJson(receiptPath(configuration), receipt);
  return cli;
}

export async function unregisterCli(configuration: ApplicationConfiguration): Promise<void> {
  await rm(receiptPath(configuration), { force: true });
}

export function cliNotice(cli: RegisteredCli): string {
  return fill(config.notice, { version: cli.version, capabilities: cli.capability_summary });
}

export function cliGuidance(cli: RegisteredCli) {
  return {
    name: config.topic,
    description: config.topic_description,
    route: fill(config.starter_route, { capabilities: cli.capability_summary, topic: config.topic }),
    text: fill(config.details, { invocation: JSON.stringify({ executable: cli.launcher, args: [config.capabilities_command] }) }),
  };
}

export async function registeredLauncher(configuration: ApplicationConfiguration): Promise<string | undefined> {
  const registration = await cliRegistration(configuration);
  return registration.state === "registered" ? registration.cli.launcher : undefined;
}
