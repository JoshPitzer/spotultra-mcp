import { extname } from "node:path";
import { shared } from "../shared/config.js";
import { pattern } from "../shared/pattern.js";
import { storageConfig } from "./config.js";

const { downloads } = storageConfig;
const unsafeCharacters = pattern(downloads.patterns.unsafe_characters);
const leadingDots = pattern(downloads.patterns.leading_dots);
const trailingDots = pattern(downloads.patterns.trailing_dots);
const segmentName = pattern(shared.patterns.safe_filename);

interface StoredName {
  readonly name: string;
  readonly source?: string;
}

export function isSafeSegment(value: string): boolean {
  return segmentName.test(value) && value !== shared.paths.current_segment && value !== shared.paths.parent_segment;
}

function cut(text: string, units: number): string {
  const characters = [...text];
  while (characters.join("").length > units) characters.pop();
  return characters.join("");
}

export function fittedName(name: string, suffix: string): string {
  const extension = extname(name);
  const stem = name.slice(0, name.length - extension.length);
  if (stem.length + suffix.length + extension.length <= downloads.max_name_characters) return stem + suffix + extension;
  const budget = downloads.max_name_characters - extension.length - suffix.length;
  const shortened = budget > 0 ? cut(stem, budget).replace(trailingDots, "") : "";
  return shortened ? shortened + suffix + extension : cut(name, downloads.max_name_characters - suffix.length).replace(trailingDots, "") + suffix;
}

export function safeFilename(candidates: readonly string[]): StoredName {
  for (const candidate of candidates) {
    const name = fittedName(candidate.replace(unsafeCharacters, downloads.replacement).replace(leadingDots, "").replace(trailingDots, ""), "");
    if (name) return { name, source: candidate };
  }
  return { name: downloads.default_filename };
}
