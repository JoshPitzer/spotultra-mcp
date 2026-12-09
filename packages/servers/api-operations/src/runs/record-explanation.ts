import { interleave } from "@spotultra/server-core";
import { runsConfig } from "./config.js";
import type { Conversion, Excluded, Gone, Unreadable } from "./types.js";

export function excludedSays(entry: Excluded): string {
  const { limits, texts } = runsConfig;
  return interleave(entry.taken ? texts.requires_excluded : texts.excludes_excluded, [entry.member, JSON.stringify(entry.values)]) + entry.names.slice(0, limits.max_names).join(texts.list_separator) + interleave(texts.excluded_reason, [entry.reason]);
}

export function convertedSays(entry: Conversion): string {
  const names: Readonly<Record<string, string>> = runsConfig.texts.format_names;
  return interleave(runsConfig.texts.converted, [JSON.stringify(entry.read), names[entry.from] ?? entry.from, entry.ref, names[entry.to] ?? entry.to, JSON.stringify(entry.sent)]);
}

export function unreadableSays(entry: Unreadable): string {
  const { texts } = runsConfig;
  return interleave(texts.unreadable_values, [String(entry.count), String(entry.present), entry.member, texts.compared_as[entry.compare as "date" | "number"], JSON.stringify(entry.example)]);
}

export function goneSays(gone: readonly Gone[]): string {
  const { limits, texts } = runsConfig;
  return interleave(texts.parents_gone, [String(gone.length), gone.slice(0, limits.max_names).map((entry) => entry.name).join(texts.list_separator)]);
}
