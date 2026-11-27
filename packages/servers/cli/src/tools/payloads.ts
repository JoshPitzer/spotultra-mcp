import { readdir } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { layoutConfig } from "../layout/config.js";
import { payloadFolder, plainSegments, type Subject } from "../layout/paths.js";
import { operationsConfig } from "../operations/config.js";
import { errors, refuse } from "../shared/errors.js";

const names = operationsConfig.arguments;

export async function payloadFiles(folder: string): Promise<readonly string[]> {
  let entries;
  try { entries = await readdir(folder, { recursive: true, withFileTypes: true }); }
  catch { return []; }
  return entries.filter((entry) => entry.isFile()).map((entry) => relative(folder, join(entry.parentPath, entry.name)).split(sep).join(layoutConfig.path_separator)).sort();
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
