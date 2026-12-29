import { KEYS, addressParts, canonicalJson, interleave, isArrayMember, shared, shortMember, valueAt, isObject, refuse, type JsonObject, type JsonValue, type ListEntry } from "@spotultra/server-core";
import { ownListPrefix, ownPlaces, ownSource, valueKinds, type Answer, type PlanStep, type Question } from "../planning/execution-contract.js";
import { runsConfig } from "./config.js";
import { recordIdentity, recordName, shownRecords } from "./match.js";
import type { RecordToken } from "./types.js";

const { errors, members, texts } = runsConfig;
const { array_suffix: arraySuffix, location_separator: locationSeparator, member_separator: memberSeparator } = shared.addresses;
const sections = members.sections;
const keys = members.table_keys;

interface Path {
  readonly path: string;
  readonly parts: readonly string[];
}

interface Row {
  readonly values: Readonly<Record<string, unknown>>;
}

interface RecordRow extends Row {
  readonly record: unknown;
}

interface ReturnedChoice {
  readonly record: unknown;
  readonly values: JsonObject;
}

export interface TakenList {
  readonly ref: string;
  readonly records: string;
  readonly list: ListEntry | undefined;
  readonly read: number;
  readonly gone: boolean;
  readonly missing: readonly string[];
  readonly paths: readonly string[];
  readonly choices: readonly ReturnedChoice[];
}

function outerArray(parts: readonly string[]): string {
  return parts.slice(0, parts.findIndex(isArrayMember) + 1).join(memberSeparator);
}

function byArray(paths: readonly Path[]): ReadonlyMap<string, readonly Path[]> {
  return Map.groupBy(paths, ({ parts }) => outerArray(parts));
}

function elementsAt(value: unknown, array: string): readonly unknown[] {
  const elements = valueAt(value, array.slice(0, -arraySuffix.length).split(memberSeparator));
  return Array.isArray(elements) ? elements : [];
}

export function recordsHeld(body: unknown, path: string): number {
  return elementsAt(body, outerArray(path.split(memberSeparator))).length;
}

function inside(paths: readonly Path[], array: string): Path[] {
  return paths.map(({ path, parts }) => ({ path, parts: parts.slice(array.split(memberSeparator).length) }));
}

function rowsOf(value: unknown, paths: readonly Path[]): Row[] {
  let rows: Row[] = [{ values: {} }];
  for (const [array, under] of byArray(paths)) {
    const found: Row[] = array.length === 0 ? [{ values: Object.fromEntries(under.map(({ path, parts }) => [path, parts.length === 0 ? value : valueAt(value, parts)])) }]
      : elementsAt(value, array).flatMap((element) => rowsOf(element, inside(under, array)));
    if (found.length) rows = rows.flatMap((row) => found.map((entry) => ({ values: { ...row.values, ...entry.values } })));
  }
  return rows;
}

function pathsOf(paths: readonly string[]): Path[] {
  return [...new Set(paths)].map((path) => ({ path, parts: path.split(memberSeparator) }));
}

function recordRows(records: readonly unknown[], paths: readonly string[], array: string): RecordRow[] {
  const read = inside(pathsOf(paths), array);
  return records.flatMap((record) => rowsOf(record, read).map((row) => ({ ...row, record })));
}

function holds({ values }: Row, path: string): boolean {
  return values[path] !== undefined && values[path] !== null;
}

function distinct(rows: readonly RecordRow[], paths: readonly string[]): ReturnedChoice[] {
  const held = rows.filter((row) => paths.every((path) => holds(row, path))).map(({ record, values }) => ({ record, values: Object.fromEntries(paths.map((path) => [path, values[path]])) as JsonObject }));
  return [...Map.groupBy(held, ({ values }) => canonicalJson(values)).values()].map(([first]) => first!);
}

function sameRecord(operation: string, list: ListEntry | undefined, chosen: unknown): (record: unknown) => boolean {
  const source = list === undefined ? undefined : ownSource(operation, "", list);
  const mark = (record: unknown): string => canonicalJson((source === undefined ? undefined : recordIdentity(record, source)) ?? record);
  const wanted = mark(chosen);
  return (record) => mark(record) === wanted;
}

function chosenRows(records: readonly unknown[], paths: readonly string[], array: string, chosen: JsonObject): readonly RecordRow[] {
  const entry = Object.keys(chosen).filter((path) => isArrayMember(path.slice(array.length)));
  return recordRows(records, [...paths, ...entry], array).filter(({ values }) => entry.every((path) => canonicalJson(values[path] ?? null) === canonicalJson(chosen[path])));
}

export function takenLists({ key: step, operation }: PlanStep, body: unknown, lists: readonly ListEntry[], section: string, wanted: readonly string[], pickOf: (ref: string) => RecordToken | undefined): TakenList[] {
  const places = ownPlaces(step, lists);
  return [...byArray(pathsOf(wanted))].map(([array, under]) => {
    const records = section + locationSeparator + array;
    const place = places.find(({ list }) => list[KEYS.records] === records);
    const ref = place?.ref ?? ownListPrefix(step) + array.slice(0, -arraySuffix.length);
    const paths = under.map(({ path }) => path);
    const elements = elementsAt(body, array);
    const pick = pickOf(ref);
    const own = pick === undefined ? [] : elements.filter(sameRecord(operation, place?.list, pick.record));
    const kept = own.length ? chosenRows(own, paths, array, pick!.value as JsonObject) : [];
    const rows = kept.length ? kept : recordRows(own.length ? own : elements, paths, array);
    const missing = kept.length ? paths.filter((path) => !rows.some((row) => holds(row, path))) : [];
    return { ref, records, list: place?.list, read: elements.length, gone: pick !== undefined && kept.length === 0, missing, paths, choices: distinct(rows, paths.filter((path) => !missing.includes(path))) };
  });
}

export function choiceName(operation: string, { list }: TakenList, { record, values }: ReturnedChoice): string {
  return list === undefined ? Object.values(values).map(String).join(texts.list_separator) : recordName(record, ownSource(operation, "", list));
}

interface OpenChoice {
  readonly step: PlanStep;
  readonly named: string;
  readonly ref: string;
  readonly list: ListEntry | undefined;
  readonly fills: readonly string[];
  readonly read: number;
  readonly gone: boolean;
  readonly offered: readonly (readonly [string, RecordToken])[];
  readonly scope: JsonObject;
}

export function choiceQuestion({ step, named, ref, list, fills, read, gone, offered, scope }: OpenChoice): Question {
  const source = list === undefined ? undefined : ownSource(step.operation, "", list);
  const shows = source === undefined ? [] : shownRecords(list, source, offered.map(([, token]) => token.record), offered.map(([, token]) => token.name), []);
  const within = source === undefined ? "" : addressParts(source[KEYS.records]).path;
  const candidates = offered.map(([key, { name, value, record }], index) => {
    const id = source === undefined ? undefined : recordIdentity(record, source);
    const taken = Object.fromEntries(Object.entries(value as JsonObject).map(([path, held]) => [shortMember(within, path), held]));
    return { token: key, [sections.name]: name, ...(id === undefined || id === null ? {} : { [keys.id]: id }), [sections.show]: { ...shows[index]?.show, ...taken } };
  });
  const ask = interleave(gone ? texts.chosen_gone : texts.several_returned, [named, fills.join(texts.list_separator)]);
  return { ref, kind: valueKinds.identity, ask, note: ask, why: ask, answer_forms: { token: true, ...(candidates.some((candidate) => keys.id in candidate) ? { id: true } : {}) }, facts: { returned_by: step.key, records_read: read, candidates: candidates as unknown as JsonValue, candidate_count: offered.length, ...scope } };
}

export function asksReturned(question: Question): boolean {
  return question.facts?.returned_by !== undefined;
}

function named(candidate: JsonObject, { id, match }: Answer): boolean {
  if (id !== undefined) return candidate[keys.id] === id;
  const shown = candidate[sections.show];
  return match !== undefined && Object.entries(match).every(([member, value]) => value === candidate[sections.name] || isObject(shown) && shown[member] === value);
}

export function chosenToken(question: Question, answers: Readonly<Record<string, Answer>>): string | undefined {
  const given = Object.entries(answers);
  const candidates = question.facts?.candidates;
  const addressed = given.some(([ref, answer]) => ref === question.ref && answer.set === undefined || answer.token !== undefined);
  if (!addressed || !Array.isArray(candidates)) return undefined;
  const fits = (candidate: JsonObject): boolean => given.every(([, answer]) => answer.token === undefined ? named(candidate, answer) : candidate.token === answer.token);
  const [chosen, ...others] = candidates.filter(isObject).filter(fits);
  if (chosen === undefined || others.length) refuse(errors.choice_unknown);
  return String(chosen.token);
}
