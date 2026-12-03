import { execFile } from "node:child_process";
import { readFile, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { isObject } from "@spotultra/gateway-core";
import { configurationConfig } from "../configuration/config.js";
import { fill } from "../configuration/text.js";
import { dataConfig } from "./config.js";

const settings = dataConfig.sync_folders;
const parentSegment = configurationConfig.files.parent_segment;
const run = promisify(execFile);

type PlatformLists<T> = Readonly<Partial<Record<string, readonly T[]>>>;
type PathStyle = typeof path.posix;
type StyleName = "posix" | "win32";

interface FileLocation {
  readonly base: "home" | "environment";
  readonly environment?: string;
  readonly segments: readonly string[];
}

interface RegistryEntry {
  readonly key: string;
  readonly value: string;
  readonly pattern: { readonly source: string; readonly flags: string };
}

interface Provider {
  readonly name: string;
  readonly environment?: PlatformLists<string>;
  readonly registry?: PlatformLists<RegistryEntry>;
  readonly files?: PlatformLists<FileLocation>;
  readonly file_field?: string;
  readonly home?: PlatformLists<string>;
  readonly volume?: PlatformLists<string>;
}

export interface SyncSystem {
  readonly platform: string;
  readonly home: string;
  readonly environment: Readonly<Record<string, string | undefined>>;
  readonly realpath: (target: string) => Promise<string>;
  readonly readText: (target: string) => Promise<string>;
  readonly run: (command: string, args: readonly string[]) => Promise<string>;
}

export interface SyncFolder {
  readonly provider: string;
  readonly sync_root: string;
}

async function boundedText(target: string): Promise<string> {
  if ((await stat(target)).size > settings.file_max_bytes) return "";
  return readFile(target, settings.text_encoding as BufferEncoding);
}

async function command(name: string, args: readonly string[]): Promise<string> {
  const { stdout } = await run(name, [...args], { encoding: settings.text_encoding as BufferEncoding, timeout: settings.registry_command.timeout_ms, maxBuffer: settings.registry_command.max_buffer_bytes, windowsHide: true });
  return stdout;
}

export const localSystem: SyncSystem = {
  platform: process.platform,
  home: homedir(),
  environment: process.env,
  realpath: (target) => realpath(target),
  readText: boundedText,
  run: command,
};

function styleFor(system: SyncSystem): PathStyle {
  const name = (settings.path_styles as Readonly<Partial<Record<string, StyleName>>>)[system.platform] ?? settings.default_path_style as StyleName;
  return path[name];
}

function keyFor(value: string, system: SyncSystem): string {
  return settings.case_insensitive.includes(system.platform) ? value.toLowerCase() : value;
}

async function resolved(target: string, system: SyncSystem, style: PathStyle): Promise<string> {
  const absolute = style.resolve(target);
  const tail: string[] = [];
  let current = absolute;
  while (true) {
    try {
      return style.join(await system.realpath(current), ...tail);
    } catch {
      const parent = style.dirname(current);
      if (parent === current) return absolute;
      tail.unshift(style.basename(current));
      current = parent;
    }
  }
}

function relativeSegments(base: string, candidate: string, system: SyncSystem, style: PathStyle): readonly string[] | undefined {
  const between = style.relative(keyFor(base, system), keyFor(candidate, system));
  if (between === "") return [];
  if (style.isAbsolute(between) || between === parentSegment || between.startsWith(`${parentSegment}${style.sep}`)) return undefined;
  return between.split(style.sep);
}

function segmentMatches(name: string, pattern: string): boolean {
  const [first = "", ...rest] = pattern.split(settings.wildcard);
  const last = rest.pop();
  if (last === undefined) return name === first;
  if (!name.startsWith(first)) return false;
  let position = first.length;
  for (const part of rest) {
    const found = name.indexOf(part, position);
    if (found === -1) return false;
    position = found + part.length;
  }
  return name.length - last.length >= position && name.endsWith(last);
}

function patternRoot(base: string, candidate: string, pattern: string, system: SyncSystem, style: PathStyle): string | undefined {
  const segments = relativeSegments(base, candidate, system, style);
  const wanted = pattern.split(settings.pattern_separator).map((part) => keyFor(part, system));
  if (segments === undefined || segments.length < wanted.length) return undefined;
  if (!wanted.every((part, index) => segmentMatches(segments[index]!, part))) return undefined;
  const original = candidate.split(style.sep);
  return style.join(base, ...original.slice(original.length - segments.length, original.length - segments.length + wanted.length));
}

function forPlatform<T>(lists: PlatformLists<T> | undefined, system: SyncSystem): readonly T[] {
  return lists?.[system.platform] ?? [];
}

async function registryRoots(entries: readonly RegistryEntry[], system: SyncSystem): Promise<readonly string[]> {
  const found = await Promise.all(entries.map(async (entry) => {
    const output = await system.run(settings.registry_command.command, settings.registry_command.arguments.map((argument) => fill(argument, { key: entry.key, value: entry.value }))).catch(() => "");
    return [...output.matchAll(new RegExp(entry.pattern.source, entry.pattern.flags))].map((match) => match[1] ?? "");
  }));
  return found.flat();
}

function locationOf(location: FileLocation, system: SyncSystem, style: PathStyle): string | undefined {
  const base = location.base === "home" ? system.home : system.environment[location.environment ?? ""];
  return base ? style.join(base, ...location.segments) : undefined;
}

async function fileRoots(provider: Provider, system: SyncSystem, style: PathStyle): Promise<readonly string[]> {
  const found = await Promise.all(forPlatform(provider.files, system).map(async (location) => {
    const target = locationOf(location, system, style);
    if (target === undefined || provider.file_field === undefined) return [];
    const parsed = await system.readText(target).then((text) => JSON.parse(text) as unknown, () => undefined);
    if (!isObject(parsed)) return [];
    return Object.values(parsed).map((account) => isObject(account) ? account[provider.file_field!] : undefined).filter((value): value is string => typeof value === "string");
  }));
  return found.flat();
}

async function declaredRoots(provider: Provider, system: SyncSystem, style: PathStyle): Promise<readonly string[]> {
  const fromEnvironment = forPlatform(provider.environment, system).map((name) => system.environment[name]);
  const [fromRegistry, fromFiles] = await Promise.all([registryRoots(forPlatform(provider.registry, system), system), fileRoots(provider, system, style)]);
  const named = [...fromEnvironment, ...fromRegistry, ...fromFiles].filter((value): value is string => typeof value === "string" && value !== "" && style.isAbsolute(value));
  return Promise.all([...new Set(named)].map((root) => resolved(root, system, style)));
}

async function providerRoot(provider: Provider, candidate: string, system: SyncSystem, style: PathStyle): Promise<string | undefined> {
  const declared = (await declaredRoots(provider, system, style)).find((root) => relativeSegments(root, candidate, system, style) !== undefined);
  if (declared !== undefined) return declared;
  const home = await resolved(system.home, system, style);
  const volume = style.parse(candidate).root;
  const named = [
    ...forPlatform(provider.home, system).map((pattern) => patternRoot(home, candidate, pattern, system, style)),
    ...forPlatform(provider.volume, system).map((pattern) => patternRoot(volume, candidate, pattern, system, style)),
  ];
  return named.find((root) => root !== undefined);
}

export async function syncFolderFor(target: string, system: SyncSystem = localSystem): Promise<SyncFolder | undefined> {
  const style = styleFor(system);
  const candidate = await resolved(target, system, style);
  for (const provider of settings.providers as readonly Provider[]) {
    const root = await providerRoot(provider, candidate, system, style);
    if (root !== undefined) return { provider: provider.name, sync_root: root };
  }
  return undefined;
}

export async function localFolderSuggestion(system: SyncSystem = localSystem): Promise<string | undefined> {
  const suggested = styleFor(system).join(system.home, settings.suggested_folder);
  return await syncFolderFor(suggested, system) === undefined ? suggested : undefined;
}
