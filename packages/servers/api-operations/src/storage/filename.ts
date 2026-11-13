import { extname } from "node:path";
import { pattern } from "../shared/pattern.js";
import { storageConfig } from "./config.js";

const { downloads } = storageConfig;
const unsafeCharacters = pattern(downloads.patterns.unsafe_characters);
const leadingDots = pattern(downloads.patterns.leading_dots);

function cut(text: string, bytes: number): string {
  const characters = [...text];
  while (Buffer.byteLength(characters.join("")) > bytes) characters.pop();
  return characters.join("");
}

function shortened(name: string): string {
  if (Buffer.byteLength(name) <= downloads.max_name_bytes) return name;
  const extension = extname(name);
  const stem = cut(name.slice(0, name.length - extension.length), downloads.max_name_bytes - Buffer.byteLength(extension));
  return stem ? stem + extension : cut(name, downloads.max_name_bytes);
}

export function safeFilename(candidates: readonly string[]): string {
  for (const candidate of candidates) {
    const name = candidate.replace(unsafeCharacters, downloads.replacement).replace(leadingDots, "").trimEnd();
    if (name) return shortened(name);
  }
  return downloads.default_filename;
}
