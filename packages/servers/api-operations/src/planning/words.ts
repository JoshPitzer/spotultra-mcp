import type { JsonValue } from "../shared/json.js";
import { pattern } from "../shared/pattern.js";
import { planningConfig } from "./config.js";

const { words } = planningConfig;
const separators = pattern(words.separators);
const whitespace = pattern(words.whitespace);
const boundaries = words.word_boundaries.map(pattern);
const fragmentEdge = pattern(words.fragment_edge);

export function normalized(value: string): string {
  return value.normalize(words.normalization as "NFC").trim().toLowerCase();
}

function compact(value: string): string {
  return normalized(value).replace(separators, "");
}

export function sameWritten(left: JsonValue, right: JsonValue): boolean {
  return left === right || compact(String(left)) === compact(String(right));
}

export function sameName(left: string, right: string): boolean {
  return normalized(left) === normalized(right);
}

export function statedIn(value: JsonValue, said: string): boolean {
  const needle = compact(typeof value === "string" ? value : JSON.stringify(value));
  return needle.length > 0 && compact(said).includes(needle);
}

function edged(character: string | undefined): boolean {
  return character !== undefined && fragmentEdge.test(character);
}

export type Standing = "alone" | "inside" | "absent";

export function standing(fragment: string, said: string): Standing {
  const needle = normalized(fragment);
  const text = normalized(said);
  if (needle.length === 0) return "absent";
  let found = false;
  for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + 1)) {
    found = true;
    const before = [...text.slice(0, at)].at(-1);
    const after = [...text.slice(at + needle.length)][0];
    if (!edged(before) && !edged(after)) return "alone";
  }
  return found ? "inside" : "absent";
}

function splitWords(value: string): string {
  let text = value;
  for (const boundary of boundaries) text = text.replace(boundary, words.word_joiner);
  return normalized(text).replace(whitespace, words.word_joiner);
}

function lastWord(value: string): string {
  const parts = splitWords(value).split(words.word_joiner);
  return parts[parts.length - 1] ?? "";
}

function decide(allowed: readonly JsonValue[], test: (candidate: JsonValue) => boolean): JsonValue[] {
  return allowed.filter(test);
}

export type ValueNames = Readonly<Record<string, readonly string[]>>;

export function fittingValues(word: JsonValue, allowed: readonly JsonValue[], meanings?: ValueNames): readonly JsonValue[] {
  if (allowed.some((candidate) => candidate === word)) return [word];
  const text = typeof word === "string" ? word : JSON.stringify(word);
  const spoken = normalized(text);
  const names = (candidate: JsonValue): readonly string[] => meanings !== undefined && Object.hasOwn(meanings, String(candidate)) ? meanings[String(candidate)]! : [];
  const ending = (candidate: JsonValue): boolean => splitWords(text).endsWith(words.word_joiner + splitWords(String(candidate)));
  const longest = Math.max(...allowed.filter(ending).map((candidate) => splitWords(String(candidate)).length));
  const steps: ((candidate: JsonValue) => boolean)[] = [
    (candidate) => names(candidate).some((name) => normalized(name) === spoken),
    (candidate) => names(candidate).some((name) => compact(name) === compact(text)),
    (candidate) => normalized(String(candidate)) === spoken,
    (candidate) => compact(String(candidate)) === compact(text),
    (candidate) => splitWords(String(candidate)) === splitWords(text),
    (candidate) => ending(candidate) && splitWords(String(candidate)).length === longest,
    (candidate) => lastWord(String(candidate)) === spoken,
  ];
  let several: readonly JsonValue[] = [];
  for (const step of steps) {
    const found = decide(allowed, step);
    if (found.length === 1) return found;
    if (found.length > 1 && several.length === 0) several = found;
  }
  return several;
}

export function mapAllowedValue(word: JsonValue, allowed: readonly JsonValue[], meanings?: ValueNames): JsonValue | undefined {
  const fitting = fittingValues(word, allowed, meanings);
  return fitting.length === 1 ? fitting[0] : undefined;
}

export function offeredValues(words: readonly JsonValue[], allowed: readonly JsonValue[], meanings?: ValueNames): { readonly values: JsonValue[]; readonly meanings?: Record<string, string[]>; readonly narrowed: boolean } {
  const fitting = words.map((word) => fittingValues(word, allowed, meanings));
  const narrowed = fitting.length > 0 && fitting.every((found) => found.length > 0) && fitting.some((found) => found.length > 1);
  const values = narrowed ? allowed.filter((candidate) => fitting.some((found) => found.includes(candidate))) : [...allowed];
  const named = meanings === undefined ? [] : Object.entries(meanings).filter(([value]) => values.some((candidate) => String(candidate) === value));
  return { values, ...(named.length === 0 ? {} : { meanings: namesOf(Object.fromEntries(named)) }), narrowed };
}

export function namesOf(meanings: ValueNames): Record<string, string[]> {
  return Object.fromEntries(Object.entries(meanings).map(([value, names]) => [value, [...names]]));
}
