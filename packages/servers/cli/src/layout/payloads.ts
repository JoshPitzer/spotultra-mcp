import { isObject } from "@spotultra/server-core";
import { layoutConfig } from "./config.js";
import { plainSegments } from "./paths.js";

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

export function validatePayloadParts(listed: unknown): readonly PayloadPart[] {
  const entries = isObject(listed) ? listed[manifest.parts] : undefined;
  if (!Array.isArray(entries)) return [];
  const parts = entries.map(listedPart);
  if (parts.some((part) => part === undefined)) return [];
  const found = parts as readonly PayloadPart[];
  const unique = (values: readonly string[]): boolean => new Set(values).size === values.length;
  return unique(found.map((part) => part.path)) && unique(found.map((part) => part.file)) ? found : [];
}

export interface PayloadReader {
  parts(folder: string): Promise<readonly PayloadPart[]>;
  bytes(folder: string, file: string): Promise<Buffer>;
}
