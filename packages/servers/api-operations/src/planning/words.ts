import { distance, pattern, type JsonValue } from "@spotultra/server-core";
import { planningConfig } from "./config.js";

const { words } = planningConfig;
const separators = pattern(words.separators);
const whitespace = pattern(words.whitespace);
const listDelimiters = pattern(words.list_delimiters);
const boundaries = words.word_boundaries.map(pattern);

export function normalized(value: string): string {
  return value.normalize(words.normalization as "NFC").trim().toLowerCase();
}

function compact(value: string): string {
  return normalized(value).replace(separators, "");
}

export function blank(value: JsonValue): boolean {
  return value === null || typeof value === "string" && value.trim().length === 0;
}

export function sameWritten(left: JsonValue, right: JsonValue): boolean {
  return left === right || compact(String(left)) === compact(String(right));
}

export function sameName(left: string, right: string): boolean {
  return normalized(left) === normalized(right);
}

function splitWords(value: string): string {
  let text = value;
  for (const boundary of boundaries) text = text.replace(boundary, words.word_joiner);
  return normalized(text).replace(whitespace, words.word_joiner);
}

function wordsOf(value: string): string[] {
  return splitWords(value).split(separators);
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
  const steps: ((candidate: JsonValue) => boolean)[] = [
    (candidate) => names(candidate).some((name) => normalized(name) === spoken),
    (candidate) => names(candidate).some((name) => compact(name) === compact(text)),
    (candidate) => normalized(String(candidate)) === spoken,
    (candidate) => compact(String(candidate)) === compact(text),
    (candidate) => splitWords(String(candidate)) === splitWords(text),
  ];
  let several: readonly JsonValue[] = [];
  for (const step of steps) {
    const found = decide(allowed, step);
    if (found.length === 1) return found;
    if (found.length > 1 && several.length === 0) several = found;
  }
  return several;
}

export type MisfitReason = "fits_several" | "fits_none";

export function misfitReason(given: readonly JsonValue[], allowed: readonly JsonValue[], meanings?: ValueNames): MisfitReason {
  return given.some((word) => fittingValues(word, allowed, meanings).length > 1) ? "fits_several" : "fits_none";
}

function sharesEnd(word: JsonValue, candidate: JsonValue): boolean {
  const text = splitWords(String(word));
  const spelled = splitWords(String(candidate));
  return text.endsWith(words.word_joiner + spelled) || lastWord(String(candidate)) === text;
}

export function mapAllowedValue(word: JsonValue, allowed: readonly JsonValue[], meanings?: ValueNames): JsonValue | undefined {
  const fitting = fittingValues(word, allowed, meanings);
  return fitting.length === 1 ? fitting[0] : undefined;
}

export function namesOf(meanings: ValueNames): Record<string, string[]> {
  return Object.fromEntries(Object.entries(meanings).map(([value, names]) => [value, [...names]]));
}

export function likelyValues(given: readonly JsonValue[], allowed: readonly JsonValue[], meanings?: ValueNames): JsonValue[] {
  const { min_word_length: least, max_distance_share: share } = planningConfig.limits.clarify;
  const whole = given.filter((entry) => typeof entry === "string" || typeof entry === "number").map(String);
  const parts = whole.flatMap((text) => text.split(listDelimiters)).filter((part) => !whole.includes(part) && !blank(part));
  const fits = (entry: JsonValue): readonly JsonValue[] => fittingValues(entry, allowed, meanings);
  const texts = [...whole, ...parts.filter((part) => fits(part).length === 0)];
  const heard = new Set(texts.flatMap(wordsOf).filter((word) => word.length >= least));
  const spellings = (candidate: JsonValue): string[] => [String(candidate), ...(meanings !== undefined && Object.hasOwn(meanings, String(candidate)) ? meanings[String(candidate)]! : [])];
  const near = (candidate: JsonValue): boolean => texts.some((text) => spellings(candidate).some((spelling) => {
    const most = Math.floor(Math.max(compact(text).length, compact(spelling).length) * share);
    return most > 0 && distance(compact(text), compact(spelling), most) <= most;
  }));
  const shares = (candidate: JsonValue): boolean => spellings(candidate).some((spelling) => wordsOf(spelling).some((word) => word.length >= least && heard.has(word)));
  const fitting = new Set([...given, ...parts].flatMap(fits));
  return allowed.filter((candidate) => fitting.has(candidate) || texts.some((text) => sharesEnd(text, candidate)) || near(candidate) || shares(candidate));
}
