import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { isObject } from "@spotultra/server-core";
import { layoutConfig } from "../layout/config.js";
import { payloadFolder, plainSegments, type Subject } from "../layout/paths.js";
import { operationsConfig } from "../operations/config.js";
import { errors, refuse } from "../shared/errors.js";

const names = operationsConfig.arguments;
const manifest = layoutConfig.payload_parts;

export interface PayloadPart {
  readonly path: string;
  readonly file: string;
}

function allowed(text: unknown): text is string {
  return typeof text === "string" && !manifest.forbidden_characters.some((character) => text.includes(character)) && plainSegments(text) !== undefined;
}

function listedPart(entry: unknown): PayloadPart | undefined {
  if (!isObject(entry)) return undefined;
  const path = entry[manifest.path];
  const file = entry[manifest.file];
  if (!allowed(path) || !allowed(file) || plainSegments(file)!.length !== 1 || file === manifest.manifest) return undefined;
  return { path, file };
}

export async function payloadFiles(folder: string): Promise<readonly PayloadPart[]> {
  let listed: unknown;
  try { listed = JSON.parse(await readFile(join(folder, manifest.manifest), layoutConfig.encoding as BufferEncoding)); }
  catch { return []; }
  const entries = isObject(listed) ? listed[manifest.parts] : undefined;
  if (!Array.isArray(entries)) return [];
  const parts = entries.map(listedPart);
  if (parts.some((part) => part === undefined)) return [];
  const found = parts as readonly PayloadPart[];
  const unique = (values: readonly string[]): boolean => new Set(values).size === values.length;
  return unique(found.map((part) => part.path)) && unique(found.map((part) => part.file)) ? found : [];
}

export function payloadName(args: Readonly<Record<string, unknown>>): readonly string[] {
  const name = args[names.payload];
  const segments = typeof name === "string" ? plainSegments(name) : undefined;
  if (segments === undefined) refuse(errors.input_invalid, names.payload);
  return segments;
}

export function payloadPath(catalog: string, subject: Subject, args: Readonly<Record<string, unknown>>): string {
  return join(catalog, ...payloadFolder(subject, payloadName(args)));
}

export function plainPath(args: Readonly<Record<string, unknown>>, name: string): string {
  const value = args[name];
  if (typeof value !== "string" || plainSegments(value) === undefined) refuse(errors.input_invalid, name);
  return value;
}
