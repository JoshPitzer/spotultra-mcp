import { KEYS, canonicalJson, isObject, shared, type JsonValue, type ValueMember } from "@spotultra/server-core";
import { planningConfig } from "./config.js";
import { levelsOf } from "./build-facts.js";
import { formInvalid } from "./request.js";
import type { StepContext } from "./step-context.js";
import type { Answer, ElementMatch } from "./types.js";

const { answers: names, errors, refs } = planningConfig;
const reasons = errors.reasons;
type Entry = Readonly<Record<string, JsonValue>>;

export type Held = JsonValue | undefined | readonly Held[];

export interface ElementAnswer {
  readonly value: JsonValue;
  readonly matches: readonly ElementMatch[];
  readonly absent: readonly (readonly number[])[];
}

export function held(value: unknown, absent: readonly (readonly number[])[]): Held {
  if (!absent.length) return value as Held;
  if (absent.some((at) => at.length === 0)) return undefined;
  if (!Array.isArray(value)) return value as Held;
  return value.map((entry, index) => held(entry, absent.flatMap(([head, ...rest]) => head === index ? [rest] : [])));
}

export function presentList(values: readonly Held[]): Held {
  return values.length > 0 && values.every((value) => value === undefined) ? undefined : values;
}

export function completed(own: Held, beside: readonly Held[], levels: number, settle: (at: readonly number[], own: Held) => Held, at: readonly number[] = []): Held {
  if (own === undefined && beside.every((entry) => entry === undefined)) return undefined;
  if (at.length === levels) return settle(at, own);
  if (![own, ...beside].some((entry) => Array.isArray(entry))) return undefined;
  const inner = (entry: Held, index: number): Held => Array.isArray(entry) ? entry[index] as Held : undefined;
  const length = Math.max(0, ...[own, ...beside].map((entry) => Array.isArray(entry) ? entry.length : 0));
  return presentList(Array.from({ length }, (_, index) => completed(inner(own, index), beside.map((entry) => inner(entry, index)), levels, settle, [...at, index])));
}

export function elementLevels(context: StepContext, member: ValueMember): number {
  return levelsOf(member[KEYS.member], shared.addresses.array_suffix) + (context.form.takesArray(member[KEYS.member]) === true ? 1 : 0);
}

export function nesting(value: JsonValue): number {
  return Array.isArray(value) ? 1 + Math.max(0, ...value.map(nesting)) : 0;
}

export function placedValue(key: string, value: JsonValue, levels: number, deepest: number): { readonly places: number; readonly at: (at: readonly number[]) => JsonValue | undefined } {
  const places = (entry: JsonValue, depth: number): number => depth === 0 ? 1 : Array.isArray(entry) ? entry.reduce<number>((sum, inner) => sum + places(inner, depth - 1), 0) : 0;
  const nested = nesting(value);
  if (nested === deepest - levels) return { places: 1, at: () => value };
  if (nested !== deepest) formInvalid(key, reasons.beside_elements);
  return { places: places(value, levels), at: (at) => at.reduce<JsonValue | undefined>((inner, index) => Array.isArray(inner) ? inner[index] : undefined, value) };
}

export function firstAt(levels: number): number[] {
  return Array.from({ length: levels }, () => 0);
}

export function memberAt(member: string, at: readonly number[]): readonly number[] {
  return at.slice(0, levelsOf(member, shared.addresses.array_suffix));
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

export function matchLeaves(key: string, given: Held, at: readonly number[]): ElementAnswer {
  if (given === undefined) return { value: null, matches: [], absent: [at] };
  if (Array.isArray(given)) {
    const placed = given.map((entry: Held, index) => matchLeaves(key, entry, [...at, index]));
    return { value: placed.map((entry) => entry.value), matches: placed.flatMap((entry) => entry.matches), absent: placed.flatMap((entry) => entry.absent) };
  }
  const value = given as JsonValue;
  const match = matchOf(value);
  if (match !== undefined) return { value: null, matches: [{ at, match }], absent: [] };
  if (soleForm(value)?.form === refs.element_forms.match) formInvalid(key, reasons.element_forms);
  return { value, matches: [], absent: [] };
}

function wrapped(levels: number): JsonValue {
  return levels > 0 ? [wrapped(levels - 1)] : null;
}

function matched(levels: number, at: readonly number[], match: Entry): ElementAnswer {
  return { value: wrapped(levels), matches: [{ at: [...at, ...firstAt(levels)], match }], absent: [] };
}

function isEntry(value: JsonValue): value is Entry {
  return isObject(value) && Object.keys(value).length > 0;
}

function entryAnswer(key: string, entry: Entry, levels: number, at: readonly number[]): ElementAnswer {
  const match = matchOf(entry);
  if (match !== undefined) return matched(levels, at, match);
  const sole = soleForm(entry);
  if (sole?.form === names.modes.value) return { value: sole.raw, matches: [], absent: [] };
  const raw = sole?.form === names.modes.each ? sole.raw : undefined;
  if (levels > 0 && Array.isArray(raw) && raw.length > 0 && raw.every(isEntry)) return listed(key, raw, levels, at);
  return formInvalid(key, reasons.element_forms);
}

function listed(key: string, entries: readonly Entry[], levels: number, at: readonly number[]): ElementAnswer {
  const answers = entries.map((entry, index) => entryAnswer(key, entry, levels - 1, [...at, index]));
  return { value: answers.map((answer) => answer.value), matches: answers.flatMap((answer) => answer.matches), absent: answers.flatMap((answer) => answer.absent) };
}

export function elementLookupAnswer(key: string, answer: Answer, levels: number): ElementAnswer | undefined {
  if (answer.matches !== undefined) return { value: answer.value ?? null, matches: answer.matches, absent: answer.absent ?? [] };
  if (answer.elements !== undefined) return listed(key, answer.elements, levels, []);
  if (answer.match !== undefined) return matched(levels, [], answer.match);
  return undefined;
}
