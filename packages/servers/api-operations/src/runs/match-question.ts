import { answerModes, recordForms, goalReason, listLabel, questionRef, valueKinds, type PlanStep, type Question, type SelectSpec } from "../planning/execution-contract.js";
import { KEYS, interleave, shortMember, type IdentitySource, type JsonObject, type JsonValue, type ValueKind } from "@spotultra/server-core";
import { listScopes } from "./codes.js";
import { runsConfig } from "./config.js";
import { kinComplete, memberValue, shownRecords } from "./match.js";
import type { ListRead, ProbeRead } from "./types.js";
import type { PooledList } from "./selection-questions.js";

const { limits, texts } = runsConfig;

export function kinSummary(read: ListRead): string {
  return (read.in_kind ?? []).map((report) => interleave(texts.in_kind_summary, [report.operation, String(report.added), String(report.failures.length), String(report.skipped)]) + (report.incomplete ? texts.in_kind_incomplete : "")).join("");
}

export function statusText(read: ProbeRead): string {
  return read.http_status === undefined ? read.status : interleave(texts.http_status, [String(read.http_status)]);
}

export function probeText(read: ProbeRead): string {
  return interleave(texts.probe_status, [read.operation, statusText(read)]);
}

function unlistedSentence(step: PlanStep, spec: { readonly id?: string }, hasReader: boolean, unconfirmed?: readonly ProbeRead[]): string {
  if (unconfirmed !== undefined) return interleave(texts.id_not_confirmed, [unconfirmed.map((entry) => probeText(entry)).join(texts.list_separator)]);
  if (spec.id !== undefined) return step.if_unlisted !== undefined ? texts.no_read_by_id : "";
  return hasReader ? texts.by_id_only : "";
}

interface MatchFacts {
  readonly step: PlanStep;
  readonly source: IdentitySource;
  readonly read: ListRead;
  readonly spec: { readonly match?: Readonly<Record<string, JsonValue>>; readonly id?: string };
  readonly shown: readonly { readonly record: unknown; readonly name: string; readonly id: JsonValue; readonly token: string }[];
  readonly unconfirmed: readonly ProbeRead[] | undefined;
  readonly suggestion?: string | undefined;
  readonly everything: boolean;
  readonly hasReader: boolean;
  readonly candidateCount: number;
  readonly offeredCount: number;
  readonly unreturned: readonly string[];
  readonly needing: PlanStep | undefined;
  readonly served: ServedLookup;
}

export interface ServedLookup {
  readonly kind: ValueKind;
  readonly open: boolean;
}

function takesValue({ kind, open }: ServedLookup): boolean {
  return open && kind !== valueKinds.identity;
}

function servedForms(served: ServedLookup): JsonObject {
  return takesValue(served) ? { [answerModes.value]: true } : {};
}

function reasonFor(step: PlanStep, needing: PlanStep | undefined): string {
  return needing === undefined ? interleave(texts.why_step, [step.key]) : goalReason(needing.operation, needing.name);
}

export function unsendableQuestion(step: PlanStep, source: IdentitySource, record: unknown, name: string, served: ServedLookup, needing: PlanStep | undefined): Question {
  const part = source[KEYS.identity_part]?.[KEYS.member] ?? source[KEYS.identity];
  const held = memberValue(record, source[KEYS.records], part);
  return {
    ref: questionRef(step), kind: served.kind, ask: interleave(takesValue(served) ? texts.identity_unsendable : texts.identity_unsendable_record, [name, listLabel(source), shortMember(source[KEYS.records], part), JSON.stringify(held ?? null)]),
    why: reasonFor(step, needing),
    answer_forms: { match: source[KEYS.match_on].map((member) => shortMember(source[KEYS.records], member)), ...(takesValue(served) ? { [answerModes.value]: true } : { [recordForms.id]: true }) },
  };
}

interface PooledFacts {
  readonly step: PlanStep;
  readonly lists: readonly PooledList[];
  readonly spec: Pick<SelectSpec, "match" | "id">;
  readonly shown: readonly { readonly name: string; readonly id: JsonValue; readonly list: string; readonly token: string }[];
  readonly count: number;
  readonly offered: number;
  readonly needing: PlanStep | undefined;
  readonly served: ServedLookup;
}

function givenText(source: IdentitySource, spec: Pick<SelectSpec, "match" | "id">): string {
  return spec.match === undefined ? interleave(texts.match_id, [JSON.stringify(spec.id ?? null)])
    : Object.entries(spec.match).map(([member, value]) => interleave(texts.match_pair, [shortMember(source[KEYS.records], member), JSON.stringify(value)])).join(texts.match_joiner);
}

function askFor(count: number): readonly string[] {
  return count === 0 ? texts.zero_match : count === 1 ? texts.single_unconfirmed : texts.several_match;
}

export function pooledQuestion({ step, lists, spec, shown, count, offered, needing, served }: PooledFacts): Question {
  const [first] = lists;
  const labels = lists.map((list) => listLabel(list.source)).join(texts.list_separator);
  const qualification = lists.some((list) => list.read.first_page_only) ? texts.first_page_only : "";
  const ask = interleave(askFor(count), [labels, first === undefined ? "" : givenText(first.source, spec), qualification]) + (count === 0 && takesValue(served) ? texts.lookup_value_ask : "");
  const match = [...new Set(lists.flatMap((list) => list.source[KEYS.match_on].map((member) => shortMember(list.source[KEYS.records], member))))];
  return {
    ref: questionRef(step), kind: served.kind, ask, why: reasonFor(step, needing),
    answer_forms: { id: true, token: shown.length > 0, match, ...servedForms(served) },
    facts: {
      records_read: lists.reduce((total, list) => total + list.read.records.length, 0), list_complete: lists.every((list) => list.read.complete),
      lists: lists.map((list) => ({ list: listLabel(list.source), records_read: list.read.records.length, list_complete: list.read.complete })),
      ...(shown.length ? { candidates: shown.map((entry) => ({ ...entry })), candidate_count: offered, candidates_cut_short: shown.length < offered, candidates_are: texts.candidates_matching } : {}),
    },
  };
}

export function matchQuestion({ step, source, read, spec, shown, unconfirmed, suggestion, everything, hasReader, candidateCount, offeredCount, unreturned, needing, served }: MatchFacts): Question {
  const label = listLabel(source);
  const given = givenText(source, spec);
  const qualification = (read.first_page_only ? texts.first_page_only : "") + (source[KEYS.scope] === listScopes.caller && candidateCount === 0 ? texts.caller_scope : "")
    + (candidateCount === 0 ? unlistedSentence(step, spec, hasReader, unconfirmed) : "");
  const used = Object.keys(spec.match ?? {});
  const shows = shownRecords(step.list, source, shown.map((candidate) => candidate.record), shown.map((candidate) => candidate.name), used);
  const unlisted = candidateCount === 0 && !everything && read.records.length > 0;
  const listed = shown.map(({ token, name, id }, index) => ({
    token, name, id,
    ...(Object.keys(shows[index]!.show).length ? { show: shows[index]!.show } : {}),
    ...(shows[index]!.naming.unnamed ? { no_name: true, named_by: shortMember(source[KEYS.records], shows[index]!.naming.member) } : {}),
  }));
  const ref = questionRef(step);
  const preview = Math.min(offeredCount, limits.candidate_preview_size);
  const shortened = preview < offeredCount;
  const more = shortened ? interleave(texts.candidates_cut, [String(offeredCount), String(preview)])
    : unlisted ? interleave(texts.not_listed, [String(read.records.length)]) : everything && listed.length ? texts.all_listed : "";
  const client = shortened ? texts.candidates_cut_client : unlisted ? texts.not_listed_client : undefined;
  const missing = unreturned.length ? interleave(texts.member_not_returned, [unreturned.map((member) => shortMember(source[KEYS.records], member)).join(texts.list_separator), String(read.records.length)]) : "";
  const ask = interleave(askFor(candidateCount), [label, given, qualification]) + missing + more + (suggestion === undefined ? "" : interleave(texts.suggest_record, [suggestion])) + (kinComplete(read) ? "" : kinSummary(read)) + (candidateCount === 0 && takesValue(served) ? texts.lookup_value_ask : "");
  const why = reasonFor(step, needing);
  return {
    ref, kind: served.kind, ask, why,
    answer_forms: { id: true, token: listed.length > 0, match: source[KEYS.match_on].filter((member) => !unreturned.includes(member)).map((member) => shortMember(source[KEYS.records], member)), ...servedForms(served) },
    facts: {
      records_read: read.records.length, list_complete: read.complete, ...(unreturned.length ? { not_returned: unreturned.map((member) => shortMember(source[KEYS.records], member)) } : {}), ...(client === undefined ? {} : { for_client: client, read: shortened ? { choices: true } : { step: step.key } }), ...(read.in_kind === undefined ? {} : { in_kind: read.in_kind as unknown as JsonValue, in_kind_complete: kinComplete(read) }),
      ...(listed.length ? { candidates: listed as unknown as JsonValue, candidate_count: offeredCount, candidates_cut_short: shortened, candidates_are: everything ? texts.candidates_all : texts.candidates_matching } : {}),
    },
  };
}
