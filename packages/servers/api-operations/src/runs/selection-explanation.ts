import { KEYS, interleave, sameNameKey, shortMember, type JsonValue, type IdentitySource } from "@spotultra/server-core";
import { runsConfig } from "./config.js";
import { excludedSays, goneSays, unreadableSays } from "./record-explanation.js";
import { kinSummary, probeText, statusText } from "./match-question.js";
import { hasIdentity, recordName, sendsDerived, sentRecordIdentity } from "./match.js";
import type { Gone, ListRead, OutsideList, Unreadable, UnverifiedLookup } from "./types.js";
import type { Matching, ObservedCondition, UnmatchedCondition } from "./selection-evidence.js";

const { limits, texts } = runsConfig;

export function valuesSeen(member: string, values: readonly string[]): string {
  return values.length ? interleave(texts.values_seen, [member, values.slice(0, limits.max_values_seen).join(texts.list_separator)]) : "";
}

export function emptySelectionExplanation(source: IdentitySource, read: ListRead, found: Matching, observed: readonly ObservedCondition[], unreadable: readonly Unreadable[], gone: readonly Gone[], callerScoped: boolean): { readonly missingRest: () => string; readonly none: () => string } {
  const seen = observed.map(({ member, value, values, holding, containing, fragments }) => {
    const hint = holding.length ? interleave(texts.part_of_text, [member, JSON.stringify(value), String(containing)]) + (fragments ? texts.part_of_text_remedy : "") : "";
    const ordered = [...holding, ...values.filter((value) => !holding.includes(value))];
    return hint + valuesSeen(member, ordered);
  }).join("");
  const left = (found.excluded ?? []).map((entry) => texts.sentence_separator + excludedSays(entry)).join("")
    + unreadable.map((entry) => texts.sentence_separator + unreadableSays(entry)).join("") + (gone.length ? texts.sentence_separator + goneSays(gone) : "");
  const missingRest = () => (callerScoped ? texts.caller_scope : "") + kinSummary(read) + left;
  const none = () => (found.unverified?.length ? texts.no_verified_matches : interleave(texts.empty_set, [source[KEYS.collection]])) + (callerScoped ? texts.caller_scope : "") + kinSummary(read) + undecidedExplanation(found.undecided.length) + left + seen;
  return { missingRest, none };
}

export function membersNotReturnedExplanation(collection: string, records: string, members: readonly string[], read: number, rest: string): { readonly names: string[]; readonly detail: string } {
  const names = members.map((member) => shortMember(records, member));
  return { names, detail: interleave(texts.condition_member_not_returned, [collection, names.join(texts.list_separator), String(read)]) + rest };
}

export function outsideListExplanation(report: OutsideList): string {
  return interleave(texts.outside_list_note, [String(report.id), report.collection, report.list, report.proven_by.operation, statusText(report.proven_by), report.tried.length ? interleave(texts.tried_first, [report.tried.map((entry) => probeText(entry)).join(texts.list_separator)]) : ""]);
}

export function unmatchedConditionExplanation(evidence: UnmatchedCondition): string {
  const stop = [evidence.collection, evidence.member, evidence.unmatched.join(texts.list_separator)];
  if (!evidence.excluded) return interleave(evidence.fragments ? texts.included_fragment_unmatched : texts.included_unmatched, stop);
  const seen = valuesSeen(evidence.member, evidence.values);
  const scope = evidence.otherConditions ? interleave(texts.exclusion_scope_others, [String(evidence.meeting)]) : texts.exclusion_scope_all;
  return interleave(evidence.fragments ? texts.exclusion_fragment_unmatched : texts.exclusion_unmatched, [...stop, scope]) + seen;
}

export function duplicatesExplanation(collection: string, dropped: number, unkeyed: boolean): string {
  return interleave(unkeyed ? texts.identical_dropped : texts.duplicates_dropped, [collection, String(dropped)]);
}

export function unlistedNameExplanation(id: JsonValue): string {
  return interleave(texts.unlisted_name, [String(id)]);
}

export function undecidedExplanation(count: number): string {
  return count ? interleave(texts.undecided, [String(count)]) : "";
}

export function ambiguousConditionExplanation(name: string, resource: IdentitySource, candidates: readonly unknown[]): string {
  const names = candidates.map((record) => recordName(record, resource));
  const told = sendsDerived(resource) || new Set(names.map(sameNameKey)).size < names.length;
  const shown = told ? candidates.map((record, index) => { const sent = sentRecordIdentity(record, resource); return hasIdentity(sent) ? String(sent) : names[index]!; }) : names;
  return interleave(texts.record_condition_ambiguous, [name, resource[KEYS.collection], shown.join(texts.list_separator)]);
}

export function goneParentExplanation(name: string, list: string, status: number | undefined): string {
  return interleave(texts.parent_gone_note, [name, list, String(status)]);
}

export function unreadableValuesExplanation(entry: Unreadable, collection: string): string {
  return interleave(texts.values_unreadable, [entry.member, collection, texts.compared_as[entry.compare as "date" | "number"], String(entry.count), JSON.stringify(entry.example)]);
}

export function unreadableChildExplanation(ref: string): string {
  return interleave(texts.child_list_unreadable, [ref]);
}

export function nestedItemName(name: string, parent: string): string {
  return interleave(texts.nested_item, [name, parent]);
}

export function childCountExplanation(minimum: number, maximum: number | undefined): string {
  return interleave(minimum === maximum ? texts.condition_says.exact_count : texts.condition_says.lower_bound, [String(minimum)]);
}

export function unverifiedSay(entries: readonly UnverifiedLookup[]): string {
  if (!entries.length) return "";
  const named = entries.slice(0, limits.max_names).map((entry) => interleave(texts.unverified_record, [(entry.record ?? entry.owner).name, String((entry.record ?? entry.owner).id), entry.operation, String(entry.http_status)]));
  return interleave(texts.unverified_records, [named.join(texts.list_separator)]);
}
