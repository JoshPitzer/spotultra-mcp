import type { JsonValue } from "../shared/json.js";
import { distance } from "../shared/distance.js";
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

export function statedAs(given: JsonValue, said: string, mapped: JsonValue | undefined, meanings?: ValueNames): boolean {
  if (statedIn(given, said)) return true;
  if (mapped === undefined) return false;
  const names = meanings !== undefined && Object.hasOwn(meanings, String(mapped)) ? meanings[String(mapped)]! : [];
  return [mapped, ...names].some((name) => statedIn(name, said));
}

export function namesOf(meanings: ValueNames): Record<string, string[]> {
  return Object.fromEntries(Object.entries(meanings).map(([value, names]) => [value, [...names]]));
}

export function likelyValues(said: string, given: readonly JsonValue[], allowed: readonly JsonValue[], meanings?: ValueNames): JsonValue[] {
  const { min_word_length: least, max_distance_share: share } = planningConfig.limits.clarify;
  const heard = new Set(normalized(said).split(separators).filter((word) => word.length >= least));
  const texts = given.filter((entry) => typeof entry === "string" || typeof entry === "number").map(String);
  const spellings = (candidate: JsonValue): string[] => [String(candidate), ...(meanings !== undefined && Object.hasOwn(meanings, String(candidate)) ? meanings[String(candidate)]! : [])];
  const near = (candidate: JsonValue): boolean => texts.some((text) => spellings(candidate).some((spelling) => {
    const most = Math.floor(Math.max(compact(text).length, compact(spelling).length) * share);
    return most > 0 && distance(compact(text), compact(spelling), most) <= most;
  }));
  const shares = (candidate: JsonValue): boolean => spellings(candidate).some((spelling) => splitWords(spelling).split(words.word_joiner).some((word) => word.length >= least && heard.has(word)));
  const fitting = new Set(given.flatMap((entry) => fittingValues(entry, allowed, meanings)));
  return allowed.filter((candidate) => fitting.has(candidate) || near(candidate) || shares(candidate));
}
