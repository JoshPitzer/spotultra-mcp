import { KEYS, interleave, isObject, type IdentitySource, type JsonValue } from "@spotultra/server-core";
import { listLabel, type PlanStep, type Question, likelyValues } from "../planning/execution-contract.js";
import { pagingModes } from "./codes.js";
import { runsConfig } from "./config.js";
import { matchQuestion, unsendableQuestion, type ServedLookup } from "./match-question.js";
import { lookupCandidates, memberValues, recordName, sentRecordIdentity } from "./match.js";
import { RunStop } from "./run-errors.js";
import type { ListRead, ProbeRead } from "./types.js";
import type { RunTokens } from "./tokens.js";

const { codes, limits, members, texts } = runsConfig;
const stops = codes.stop_reasons;
const tokenKinds = codes.token_kinds;
const errorMembers = members.error;

export interface SelectionQuestionFacts {
  readonly constraints: () => { member: string; value: unknown }[];
  readonly needing: () => PlanStep | undefined;
  readonly served: () => ServedLookup;
  readonly hasReader: () => boolean;
  readonly scope: () => { request_item: number; selection_scope: string; item: string } | undefined;
}

export function incompleteSelectionRead(collection: string, read: ListRead): RunStop {
  const reasons: Readonly<Record<string, string>> = texts.stop_reasons;
  const stop = read.stop;
  const cause = stop?.reason ?? (read.first_page_only ? pagingModes["first-page-only"] : undefined);
  const reason = cause === undefined ? reasons.unknown! : reasons[cause] ?? cause;
  const error = stop?.page_error;
  const stated = error?.[errorMembers.http_status];
  const errorCode = error?.[errorMembers.error_code];
  const plainCode = error?.[errorMembers.code];
  const httpStatus = typeof stated === "number" ? String(stated) : undefined;
  const code = typeof errorCode === "string" || typeof errorCode === "number" ? String(errorCode) : typeof plainCode === "string" ? plainCode : texts.no_code;
  const answer = httpStatus === undefined ? "" : interleave(texts.page_answer, [httpStatus, code, stop?.retry_after_ms === undefined ? "" : interleave(texts.retry_after, [String(stop.retry_after_ms)])]);
  return new RunStop(stops.list_incomplete, interleave(texts.list_incomplete, [collection, reason, String(read.pages), String(read.records.length)]) + answer + texts.list_incomplete_remedy, undefined, undefined, {
    list: collection, stop_reason: cause ?? null, pages_read: read.pages, records_read: read.records.length,
    ...(httpStatus === undefined ? {} : { http_status: Number(httpStatus) }), ...(errorCode === undefined ? {} : { error_code: code }), ...(stop?.retry_after_ms === undefined ? {} : { retry_after_ms: stop.retry_after_ms }), resumable: false,
  });
}

export function unreturnedSelectionMembers(read: ListRead, records: string, members: readonly string[]): string[] {
  if (read.records.length === 0 || !read.complete) return [];
  return members.filter((member) => read.records.every((record) => memberValues(record, records, member).every((value) => value === undefined || value === null)));
}

function scoped(question: Question, spec: { readonly match?: Readonly<Record<string, JsonValue>>; readonly id?: string }, facts: SelectionQuestionFacts): Question {
  const scope = facts.scope();
  return scope === undefined ? question : {
    ...question, facts: { ...question.facts, ...scope,
      selection_spec: { ...(spec.match === undefined ? {} : { match: { ...spec.match } }), ...(spec.id === undefined ? {} : { id: spec.id }) } },
  };
}

export class RunSelectionQuestions {
  constructor(private readonly tokens: RunTokens) {}

  unsendable(step: PlanStep, source: IdentitySource, record: unknown, name: string, spec: { readonly match?: Readonly<Record<string, JsonValue>>; readonly id?: string }, facts: SelectionQuestionFacts): RunStop {
    const question = scoped(unsendableQuestion(step, source, record, name, facts.served(), facts.needing()), spec, facts);
    return new RunStop(stops.identity_unsendable, question.ask, question);
  }

  build(step: PlanStep, source: IdentitySource, read: ListRead, candidates: readonly unknown[], spec: { readonly match?: Readonly<Record<string, JsonValue>>; readonly id?: string }, facts: SelectionQuestionFacts, unconfirmed?: readonly ProbeRead[], previousQuestion?: Question, full = false): RunStop {
    if (!read.complete && !read.first_page_only && unconfirmed === undefined) return incompleteSelectionRead(listLabel(source), read);
    const everything = candidates.length === 0 && read.complete;
    const eligible = everything ? lookupCandidates(read.records, source, {}, new Map(), facts.constraints()) : candidates;
    const offered = eligible.filter((record) => {
      const id = sentRecordIdentity(record, source);
      return id !== undefined && id !== null;
    });
    const nameMember = source[KEYS.name];
    const named = nameMember === null ? undefined : spec.match?.[nameMember];
    const names = everything && typeof named === "string" ? offered.map((record) => recordName(record, source)) : [];
    const likely = everything && typeof named === "string" ? likelyValues([named], names) : [];
    const suggestion = likely.length === 1 ? String(likely[0]) : undefined;
    if (suggestion !== undefined) {
      const index = names.indexOf(suggestion);
      offered.unshift(...offered.splice(index, 1));
    }
    const previous = new Map<JsonValue, string>();
    const preview = previousQuestion?.facts?.candidates;
    if (Array.isArray(preview)) {
      for (const choice of preview) if (isObject(choice) && typeof choice.token === "string" && choice.id != null) previous.set(choice.id, choice.token);
    }
    const visible = full ? offered : offered.slice(0, limits.candidate_preview_size);
    const shown = visible.map((record) => {
      const name = recordName(record, source);
      const id = sentRecordIdentity(record, source) ?? null;
      const token = previous.get(id) ?? this.tokens.register({ kind: tokenKinds.record, operation: step.operation, value: id, record, name });
      return { record, name, id, token };
    });
    if (shown.length) this.tokens.save();
    const used = Object.keys(spec.match ?? {});
    const unreturned = candidates.length === 0 ? unreturnedSelectionMembers(read, source[KEYS.records], used) : [];
    const needing = facts.needing();
    const reason = unconfirmed !== undefined ? stops.id_not_confirmed : candidates.length === 0 ? stops.no_match : stops.several_matches;
    const question = scoped(matchQuestion({ step, source, read, shown, spec, unconfirmed, suggestion, everything, candidateCount: candidates.length, offeredCount: offered.length, unreturned, needing,
      hasReader: facts.hasReader(), served: facts.served() }), spec, facts);
    return new RunStop(reason, question.ask, offered.length > limits.candidate_preview_size ? { ...question, lookup: { step: step.key, ...(spec.match === undefined ? {} : { match: spec.match }), ...(spec.id === undefined ? {} : { id: spec.id }) } } : question);
  }
}
