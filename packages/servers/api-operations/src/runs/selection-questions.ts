import { KEYS, interleave, isObject, type IdentitySource, type JsonValue } from "@spotultra/server-core";
import { listLabel, sourceKey, type PlanStep, type Question, type SelectSpec, likelyValues } from "../planning/execution-contract.js";
import { pagingModes } from "./codes.js";
import { runsConfig } from "./config.js";
import { shownCode } from "./execution-failures.js";
import { matchQuestion, pooledQuestion, unsendableQuestion, type ServedLookup } from "./match-question.js";
import { lookupCandidates, memberValues, recordName, sentRecordIdentity } from "./match.js";
import { RunStop } from "./run-errors.js";
import { membersNotReturnedExplanation } from "./selection-explanation.js";
import type { ListRead, ProbeRead } from "./types.js";
import type { RunTokens } from "./tokens.js";

const { codes, limits, members, texts } = runsConfig;
const stops = codes.stop_reasons;
const tokenKinds = codes.token_kinds;
const errorMembers = members.error;
const keys = members.table_keys;

export interface SelectionQuestionFacts {
  readonly constraints: () => { member: string; value: unknown }[];
  readonly needing: () => PlanStep | undefined;
  readonly served: () => ServedLookup;
  readonly hasReader: () => boolean;
  readonly scope: () => { request_item: number; selection_scope: string; item: string } | undefined;
}

export interface PooledList {
  readonly step: PlanStep;
  readonly source: IdentitySource;
  readonly read: ListRead;
  readonly spec: Pick<SelectSpec, "match" | "id">;
}

export interface PooledFit {
  readonly list: PooledList;
  readonly record: unknown;
}

export function incompleteSelectionRead(collection: string, read: ListRead): RunStop {
  const reasons: Readonly<Record<string, string>> = texts.stop_reasons;
  const stop = read.stop;
  const cause = stop?.reason ?? (read.first_page_only ? pagingModes["first-page-only"] : undefined);
  const reason = cause === undefined ? reasons.unknown! : reasons[cause] ?? cause;
  const error = stop?.page_error;
  const stated = error?.[errorMembers.http_status];
  const errorCode = error?.[errorMembers.error_code];
  const httpStatus = typeof stated === "number" ? String(stated) : undefined;
  const code = shownCode(error) ?? texts.no_code;
  const answer = httpStatus === undefined ? "" : interleave(texts.page_answer, [httpStatus, code, stop?.retry_after_ms === undefined ? "" : interleave(texts.retry_after, [String(stop.retry_after_ms)])]);
  return new RunStop(stops.list_incomplete, interleave(texts.list_incomplete, [collection, reason, String(read.pages), String(read.records.length)]) + answer + texts.list_incomplete_remedy, undefined, undefined, {
    list: collection, stop_reason: cause ?? null, pages_read: read.pages, records_read: read.records.length,
    ...(httpStatus === undefined ? {} : { http_status: Number(httpStatus) }), ...(errorCode === undefined ? {} : { error_code: code }), ...(stop?.retry_after_ms === undefined ? {} : { retry_after_ms: stop.retry_after_ms }), resumable: false,
  });
}

export function membersNotReturned(collection: string, records: string, members: readonly string[], read: number, rest = ""): RunStop {
  const { names, detail } = membersNotReturnedExplanation(collection, records, members, read, rest);
  return new RunStop(stops.member_not_returned, detail, undefined, undefined, { list: collection, members_not_returned: names, records_read: read });
}

export function unreturnedSelectionMembers(read: ListRead, records: string, members: readonly string[]): string[] {
  if (read.records.length === 0 || !read.complete) return [];
  return members.filter((member) => read.records.every((record) => memberValues(record, records, member).every((value) => value === undefined || value === null)));
}

interface Found {
  readonly record: unknown;
  readonly source: IdentitySource;
}

type Offered<T extends Found> = T & { readonly id: JsonValue };

function offerable<T extends Found>(found: readonly T[]): Offered<T>[] {
  return found.flatMap((entry) => {
    const id = sentRecordIdentity(entry.record, entry.source);
    return id === undefined || id === null ? [] : [{ ...entry, id }];
  });
}

function scoped(question: Question, spec: Pick<SelectSpec, "match" | "id">, facts: SelectionQuestionFacts): Question {
  const scope = facts.scope();
  return scope === undefined ? question : {
    ...question, facts: { ...question.facts, ...scope,
      selection_spec: { ...(spec.match === undefined ? {} : { match: { ...spec.match } }), ...(spec.id === undefined ? {} : { id: spec.id }) } },
  };
}

export class RunSelectionQuestions {
  constructor(private readonly tokens: Pick<RunTokens, "register" | "save">) {}

  unsendable(step: PlanStep, source: IdentitySource, record: unknown, name: string, spec: Pick<SelectSpec, "match" | "id">, facts: SelectionQuestionFacts): RunStop {
    const question = scoped(unsendableQuestion(step, source, record, name, facts.served(), facts.needing()), spec, facts);
    return new RunStop(stops.identity_unsendable, question.ask, question);
  }

  private shown<T extends Found>(offered: readonly Offered<T>[], full: boolean, previous: ReadonlyMap<JsonValue, string> = new Map()): (Offered<T> & { readonly name: string; readonly token: string })[] {
    const shown = (full ? offered : offered.slice(0, limits.candidate_preview_size)).map((entry) => {
      const name = recordName(entry.record, entry.source);
      return { ...entry, name, token: previous.get(entry.id) ?? this.tokens.register({ kind: tokenKinds.record, operation: entry.source[KEYS.operation], list: sourceKey(entry.source), value: entry.id, record: entry.record, name }) };
    });
    if (shown.length) this.tokens.save();
    return shown;
  }

  pooled(step: PlanStep, lists: readonly PooledList[], found: readonly PooledFit[], spec: Pick<SelectSpec, "match" | "id">, facts: SelectionQuestionFacts): RunStop {
    const unread = lists.find((list) => !list.read.complete && !list.read.first_page_only);
    if (unread !== undefined) return incompleteSelectionRead(listLabel(unread.source), unread.read);
    const offered = offerable(found.map(({ list, record }) => ({ list, record, source: list.source })));
    const shown = this.shown(offered, false).map(({ name, id, list, token }) => ({ name, id, list: listLabel(list.source), token }));
    const question = scoped(pooledQuestion({ step, lists, spec, shown, count: found.length, offered: offered.length, needing: facts.needing(), served: facts.served() }), spec, facts);
    return new RunStop(found.length === 0 ? stops.no_match : stops.several_matches, question.ask, question);
  }

  build(step: PlanStep, source: IdentitySource, read: ListRead, candidates: readonly unknown[], spec: Pick<SelectSpec, "match" | "id">, facts: SelectionQuestionFacts, unconfirmed?: readonly ProbeRead[], previousQuestion?: Question, full = false): RunStop {
    if (!read.complete && !read.first_page_only && unconfirmed === undefined) return incompleteSelectionRead(listLabel(source), read);
    const everything = candidates.length === 0 && read.complete;
    const eligible = everything ? lookupCandidates(read.records, source, {}, new Map(), facts.constraints()) : candidates;
    const offered = offerable(eligible.map((record) => ({ record, source })));
    const nameMember = source[KEYS.name];
    const named = nameMember === null ? undefined : spec.match?.[nameMember];
    const names = everything && typeof named === "string" ? offered.map((entry) => recordName(entry.record, source)) : [];
    const likely = everything && typeof named === "string" ? likelyValues([named], names) : [];
    const suggestion = likely.length === 1 ? String(likely[0]) : undefined;
    if (suggestion !== undefined) {
      const index = names.indexOf(suggestion);
      offered.unshift(...offered.splice(index, 1));
    }
    const previous = new Map<JsonValue, string>();
    const preview = previousQuestion?.facts?.candidates;
    if (Array.isArray(preview)) {
      for (const choice of preview) {
        if (!isObject(choice)) continue;
        const { token, [keys.id]: id } = choice;
        if (typeof token === "string" && id != null) previous.set(id, token);
      }
    }
    const shown = this.shown(offered, full, previous);
    const used = Object.keys(spec.match ?? {});
    const unreturned = candidates.length === 0 ? unreturnedSelectionMembers(read, source[KEYS.records], used) : [];
    const needing = facts.needing();
    const reason = unconfirmed !== undefined ? stops.id_not_confirmed : candidates.length === 0 ? stops.no_match : stops.several_matches;
    const question = scoped(matchQuestion({ step, source, read, shown, spec, unconfirmed, suggestion, everything, candidateCount: candidates.length, offeredCount: offered.length, unreturned, needing,
      hasReader: facts.hasReader(), served: facts.served() }), spec, facts);
    return new RunStop(reason, question.ask, offered.length > limits.candidate_preview_size ? { ...question, lookup: { step: step.key, ...(spec.match === undefined ? {} : { match: spec.match }), ...(spec.id === undefined ? {} : { id: spec.id }) } } : question);
  }
}
