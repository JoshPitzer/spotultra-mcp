import { KEYS, canonicalJson, isObject, type JsonValue, type ValueMember } from "@spotultra/server-core";
import { planningConfig } from "./config.js";
import { levelsOf } from "./build-facts.js";
import { formInvalid } from "./request.js";
import type { StepContext } from "./step-context.js";
import type { Answer, ElementMatch } from "./types.js";

const { answers: names, errors, refs } = planningConfig;
const reasons = errors.reasons;
type Entry = Readonly<Record<string, JsonValue>>;

export interface ElementAnswer {
  readonly value: JsonValue;
  readonly matches: readonly ElementMatch[];
}

export function elementLevels(context: StepContext, member: ValueMember): number {
  return levelsOf(member[KEYS.member], refs.array_marker) + (context.form.takesArray?.(member[KEYS.member]) === true ? 1 : 0);
}

export function firstAt(levels: number): number[] {
  return Array.from({ length: levels }, () => 0);
}

export function memberAt(member: string, at: readonly number[]): readonly number[] {
  return at.slice(0, levelsOf(member, refs.array_marker));
}

export function within(at: readonly number[], prefix: readonly number[]): boolean {
  return prefix.every((index, depth) => at[depth] === index);
}

export function atIndex(value: JsonValue | undefined, at: readonly number[]): JsonValue | undefined;
export function atIndex(value: unknown, at: readonly number[]): unknown;
export function atIndex(value: unknown, at: readonly number[]): unknown {
  return at.reduce<unknown>((inner, index) => Array.isArray(inner) ? inner[index] : inner, value);
}

export function withAt(value: JsonValue, at: readonly number[], leaf: JsonValue): JsonValue {
  const [head, ...rest] = at;
  if (head === undefined || !Array.isArray(value)) return leaf;
  return value.map((entry, index) => index === head ? withAt(entry, rest, leaf) : entry);
}

export function statedLeaves(value: JsonValue, matches: readonly Pick<ElementMatch, "at">[], at: readonly number[] = []): JsonValue[] {
  if (!Array.isArray(value)) return value === null ? [] : [value];
  const matched = new Set(matches.map((entry) => canonicalJson(entry.at)));
  return value.flatMap((entry, index) => matched.has(canonicalJson([...at, index])) ? [] : statedLeaves(entry, matches, [...at, index]));
}

export function soleForm(value: JsonValue): { readonly form: string; readonly raw: JsonValue } | undefined {
  if (!isObject(value)) return undefined;
  const [form, ...rest] = Object.keys(value);
  return form === undefined || rest.length ? undefined : { form, raw: value[form] ?? null };
}

export function matchOf(value: JsonValue): Entry | undefined {
  const sole = soleForm(value);
  return sole?.form === refs.element_forms.match && isObject(sole.raw) && Object.keys(sole.raw).length > 0 ? sole.raw : undefined;
}

export function matchLeaves(key: string, value: JsonValue, at: readonly number[]): ElementAnswer {
  const match = matchOf(value);
  if (match !== undefined) return { value: null, matches: [{ at, match }] };
  if (soleForm(value)?.form === refs.element_forms.match) formInvalid(key, reasons.element_forms);
  if (!Array.isArray(value)) return { value, matches: [] };
  const placed = value.map((entry, index) => matchLeaves(key, entry, [...at, index]));
  return { value: placed.map((entry) => entry.value), matches: placed.flatMap((entry) => entry.matches) };
}

function wrapped(levels: number): JsonValue {
  return levels > 0 ? [wrapped(levels - 1)] : null;
}

function matched(levels: number, at: readonly number[], match: Entry): ElementAnswer {
  return { value: wrapped(levels), matches: [{ at: [...at, ...firstAt(levels)], match }] };
}

function isEntry(value: JsonValue): value is Entry {
  return isObject(value) && Object.keys(value).length > 0;
}

function entryAnswer(key: string, entry: Entry, levels: number, at: readonly number[]): ElementAnswer {
  const match = matchOf(entry);
  if (match !== undefined) return matched(levels, at, match);
  const sole = soleForm(entry);
  if (sole?.form === names.modes.value) return { value: sole.raw, matches: [] };
  const raw = sole?.form === names.modes.each ? sole.raw : undefined;
  if (levels > 0 && Array.isArray(raw) && raw.length > 0 && raw.every(isEntry)) return listed(key, raw, levels, at);
  return formInvalid(key, reasons.element_forms);
}

function listed(key: string, entries: readonly Entry[], levels: number, at: readonly number[]): ElementAnswer {
  const answers = entries.map((entry, index) => entryAnswer(key, entry, levels - 1, [...at, index]));
  return { value: answers.map((answer) => answer.value), matches: answers.flatMap((answer) => answer.matches) };
}

export function elementLookupAnswer(key: string, answer: Answer, levels: number): ElementAnswer | undefined {
  if (answer.matches !== undefined) return { value: answer.value ?? null, matches: answer.matches };
  if (answer.elements !== undefined) return listed(key, answer.elements, levels, []);
  if (answer.match !== undefined) return matched(levels, [], answer.match);
  return undefined;
}
