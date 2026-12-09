import { cp, lstat, mkdir, readdir, realpath, rename, rm, rmdir, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { configurationConfig } from "../configuration/config.js";
import type { DataLayoutSettings } from "../configuration/data.js";
import { dataConfig } from "./config.js";

const settings = dataConfig.relocation;
const fileSettings = configurationConfig.files;

export type RelocationChoice = "move" | "leave" | "none";
type Method = "renamed" | "copied";
type OldFolder = "removed" | "left_behind";

export interface RelocationInput {
  readonly from: string | undefined;
  readonly to: string;
  readonly choice: RelocationChoice;
  readonly layout: DataLayoutSettings;
}

export interface Relocation {
  readonly moved?: { readonly state: "moved"; readonly from: string; readonly to: string; readonly method: Method; readonly old_folder: OldFolder; readonly reason?: RelocationReason };
  readonly previous_data_root?: { readonly path: string; readonly user_content: readonly string[]; readonly safe_to_delete: boolean };
}

export interface RelocationReason {
  readonly code: string;
  readonly error: unknown;
}

interface Transfer {
  readonly method: Method;
  readonly old_folder: OldFolder;
  readonly reason?: RelocationReason;
}

interface RelocationFacts {
  readonly from: string;
  readonly to: string;
  readonly entries?: readonly string[];
  readonly reason?: RelocationReason;
}

export class RelocationRefusal extends Error {
  constructor(readonly code: string, readonly facts: RelocationFacts) {
    super(code);
  }
}

export function relocationChoice(move: boolean, leave: boolean): RelocationChoice {
  return move ? "move" : leave ? "leave" : "none";
}

function codeOf(error: unknown): string {
  return error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : "";
}

function refuse(refusal: { readonly code: string }, facts: RelocationFacts): RelocationRefusal {
  return new RelocationRefusal(refusal.code, facts);
}

function reasonFor(error: unknown): RelocationReason {
  return { code: codeOf(error), error };
}

async function isDirectory(path: string): Promise<boolean> {
  return stat(path).then((status) => status.isDirectory(), () => false);
}

async function canonical(path: string): Promise<string> {
  return realpath(path).catch(() => path);
}

function inside(parent: string, child: string): boolean {
  const between = relative(parent, child);
  return between === "" || !(isAbsolute(between) || between === fileSettings.parent_segment || between.startsWith(`${fileSettings.parent_segment}${sep}`));
}

async function holdsFile(path: string): Promise<boolean> {
  if (!(await lstat(path)).isDirectory()) return true;
  const entries = await readdir(path, { recursive: true, withFileTypes: true });
  return entries.some((entry) => !entry.isDirectory());
}

export async function userContent(root: string, layout: DataLayoutSettings): Promise<readonly string[]> {
  const reproducible = new Set(settings.reproducible.map((key) => layout[key as keyof DataLayoutSettings]));
  const names = (await readdir(root)).filter((name) => !reproducible.has(name));
  const held = await Promise.all(names.map(async (name) => await holdsFile(join(root, name)) ? name : undefined));
  return held.filter((name): name is string => name !== undefined).sort();
}

async function fileSizes(root: string): Promise<ReadonlyMap<string, number>> {
  const entries = (await readdir(root, { recursive: true, withFileTypes: true })).filter((entry) => !entry.isDirectory());
  return new Map(await Promise.all(entries.map(async (entry) => {
    const path = join(entry.parentPath, entry.name);
    return [relative(root, path), (await lstat(path)).size] as const;
  })));
}

async function sameFiles(from: string, to: string): Promise<boolean> {
  const [source, copy] = await Promise.all([fileSizes(from), fileSizes(to)]);
  return source.size === copy.size && [...source].every(([path, size]) => copy.get(path) === size);
}

async function discard(path: string): Promise<void> {
  await rm(path, { recursive: true, force: true, maxRetries: settings.remove.max_retries, retryDelay: settings.remove.retry_delay });
}

async function transfer(from: string, to: string, values: RelocationFacts): Promise<Transfer> {
  try {
    await rename(from, to);
    return { method: "renamed", old_folder: "removed" };
  } catch (error) {
    if (!settings.cross_device_errors.includes(codeOf(error))) throw refuse(settings.refusals.failed, { ...values, reason: reasonFor(error) });
  }
  try {
    await cp(from, to, { recursive: true, errorOnExist: true, force: false, preserveTimestamps: true, verbatimSymlinks: true });
  } catch (error) {
    await discard(to);
    throw refuse(settings.refusals.failed, { ...values, reason: reasonFor(error) });
  }
  if (!await sameFiles(from, to)) {
    await discard(to);
    throw refuse(settings.refusals.incomplete, values);
  }
  try {
    await rm(from, { recursive: true, maxRetries: settings.remove.max_retries, retryDelay: settings.remove.retry_delay });
    return { method: "copied", old_folder: "removed" };
  } catch (error) {
    return { method: "copied", old_folder: "left_behind", reason: reasonFor(error) };
  }
}

async function move(from: string, to: string, values: RelocationFacts): Promise<NonNullable<Relocation["moved"]>> {
  if (inside(from, to) || inside(to, from)) throw refuse(settings.refusals.nested, values);
  if (await isDirectory(to)) {
    const present = (await readdir(to)).sort();
    if (present.length > 0) throw refuse(settings.refusals.target_not_empty, { ...values, entries: present });
    await rmdir(to);
  }
  await mkdir(dirname(to), { recursive: true, mode: fileSettings.private_directory_mode });
  const result = await transfer(from, to, values);
  return { state: "moved", from, to, ...result };
}

export async function relocate(input: RelocationInput): Promise<Relocation> {
  const values: RelocationFacts = { from: input.from ?? "", to: input.to };
  const present = input.from !== undefined && await isDirectory(input.from);
  if (input.choice === "move" && input.from === undefined) throw refuse(settings.refusals.not_recorded, values);
  if (input.choice === "move" && !present) throw refuse(settings.refusals.source_missing, values);
  if (!present) return {};
  const from = await canonical(input.from!);
  const to = await canonical(input.to);
  if (relative(from, to) === "") return {};
  const located = { ...values, from, to };
  if (input.choice === "move") return { moved: await move(from, to, located) };
  const entries = await userContent(from, input.layout);
  const listed = { ...located, entries };
  if (entries.length > 0 && input.choice === "none") throw refuse(settings.refusals.choice_required, listed);
  return { previous_data_root: { path: from, user_content: [...entries], safe_to_delete: entries.length === 0 } };
}
