import type { RunView, RunItemView, StateView } from "./state.js";
import { conditionSays, conditionsView, setConditions, type ReadAs, type SentenceContext } from "./condition-sentences.js";
import { kinComplete, memberValues } from "./match.js";
import { KEYS, executionConfig, interleave, isObject, type JsonObject, type JsonValue } from "@spotultra/server-core";
import { excludesValues, table, testReadings, type PlanSet, type SetCondition } from "../planning/execution-contract.js";
import { itemOutcomes, recordState, settled } from "./progress.js";
import { selectionRefs, sourceRef, runsOnce, readOnly } from "./run-facts.js";
import { targetsOf } from "./target-evidence.js";
import { runsConfig } from "./config.js";
import type { PendingWrite, RecordRun, Returned, ReviewedWrite, ListRead, Selection, StepResult } from "./types.js";

const { limits, members, texts } = runsConfig;
const sections = members.sections;
const invoked = executionConfig.invoke.statuses;
const ending: readonly string[] = [invoked.accepted];
const reasonMembers: readonly string[] = [members.error.code, members.error.error_code, members.error.error_message, members.error.detail];

export { readOnly, repeatedSteps } from "./run-facts.js";

export type Targets = ReadonlyMap<unknown, JsonObject>;
const recordTargets = new WeakMap<StateView<RecordRun>, Targets>();

export function json(value: unknown): JsonValue {
  return value as JsonValue;
}

export function capped<T>(values: readonly T[]): T[] {
  return values.slice(0, limits.max_names);
}

export function worded(run: RunView, text: string): string {
  if (!readOnly(run)) return text;
  let said = text;
  for (const pair of texts.read_wording) said = said.split(pair.of_a_write).join(pair.of_a_read);
  return said;
}

export function setTargets(run: RunView): Targets {
  const set = run.plan.set;
  if (set === undefined) return new Map();
  const held = run.recordRun === undefined ? undefined : recordTargets.get(run.recordRun);
  if (held !== undefined) return held;
  const targets = new Map<unknown, JsonObject>();
  for (const ref of selectionRefs(run)) {
    for (const [record, facts] of targetsOf(run, run.plan.steps.find((step) => step.key === sourceRef(run, ref)), run.selections.get(ref))) targets.set(record, facts);
  }
  if (run.recordRun !== undefined) recordTargets.set(run.recordRun, targets);
  return targets;
}

function itemTarget(targets: Targets, item: RunItemView): JsonObject {
  const target = item.record === undefined ? undefined : targets.get(item.record);
  if (target === undefined) return {};
  const { name: _name, ...facts } = target;
  return facts;
}

export function origin(run: RunView, record: unknown): string | undefined {
  return record !== null && typeof record === "object" ? run.origins.get(record)?.operation : undefined;
}

export function returnedEntry(entry: Returned): JsonObject {
  return { [sections.for]: entry.ref, ...(entry.text === undefined ? {} : { [sections.text]: entry.text }), [sections.value]: entry.value };
}

function returnedView(item: RunItemView): JsonObject {
  const returned = [...item.steps.entries()].flatMap(([step, result]) => (result.returned ?? []).map((entry) => ({ step, ...returnedEntry(entry) })));
  return returned.length ? { [sections.returned]: returned } : {};
}

export function pendingItem(run: RunView, write: PendingWrite): RunItemView | undefined {
  return runsOnce(run, write.step) ? undefined : (run.items ?? []).find((item) => item.index === write.item);
}

export function itemView(run: RunView, item: RunItemView, targets: Targets, reads?: ReadonlyMap<RunItemView, JsonObject>): JsonObject {
  const notes = [...item.steps.values()].map((result) => result.note).filter((note): note is string => note !== undefined).map((note) => worded(run, note));
  const tokens = [...item.steps.values()].map((result) => result.handle_tokens).filter((entry) => entry !== undefined);
  const errorsSeen = [...item.steps.entries()].filter(([, result]) => result.error !== undefined).map(([step, result]) => ({ step, http_status: result.http_status ?? null, error: json(result.error), ...locatedView(result) }));
  const failures = reasons(item).filter((failure) => !errorsSeen.some((seen) => seen.step === failure.step));
  const answered = [...item.steps.entries()].flatMap(([step, result]) => {
    const response = result.result?.response;
    const headers = isObject(response) && isObject(response.headers) ? response.headers : {};
    const absent = isObject(response) && Array.isArray(response.headers_not_sent) ? response.headers_not_sent : [];
    return ending.includes(result.outcome) && (Object.keys(headers).length || absent.length) ? [{ step, http_status: result.http_status ?? null, ...(Object.keys(headers).length ? { headers: json(headers) } : {}), ...(absent.length ? { headers_not_sent: json(absent) } : {}) }] : [];
  });
  return {
    ...(item.setRef ? { set: item.setRef } : {}), ...(item.name.length ? { item: item.name } : {}), ...itemTarget(targets, item), outcomes: itemOutcomes(run, item), ...returnedView(item),
    ...reads?.get(item),
    ...(notes.length ? { notes } : {}), ...(tokens.length ? { handle_tokens: json(Object.assign({}, ...tokens)) } : {}), ...(errorsSeen.length ? { errors: errorsSeen } : {}), ...(failures.length ? { failures } : {}), ...(answered.length ? { accepted: answered } : {}),
  };
}

function locatedView({ located }: Readonly<StepResult>): JsonObject {
  return located === undefined ? {} : { [sections.located]: json(located) };
}

function reasons(item: RunItemView): JsonObject[] {
  return [...item.steps.entries()].flatMap(([step, result]) => {
    if (result.outcome === invoked.completed) return [];
    const reported = result.result?.operation_error;
    const source = result.error ?? (isObject(reported) ? reported : undefined);
    if (source === undefined) return [];
    const stated = Object.fromEntries(reasonMembers.filter((member) => source[member] !== undefined).map((member) => [member, json(source[member])]));
    return [{ step, ...(result.http_status === undefined ? {} : { http_status: result.http_status }), ...stated, ...locatedView(result) }];
  });
}

export function unfinished(run: RunView, item: RunItemView, targets: Targets): JsonObject | undefined {
  const outcomes = itemOutcomes(run, item);
  const state = recordState(outcomes);
  if (settled(state)) return undefined;
  const notes = [...new Set([...item.steps.values()].map((result) => result.note).filter((note): note is string => note !== undefined))];
  const failures = reasons(item);
  return { item: item.name, ...(item.setRef ? { set: item.setRef } : {}), ...itemTarget(targets, item), state, outcomes, ...(notes.length ? { notes } : {}), ...(failures.length ? { failures } : {}) };
}

function shownHeader([name, value]: readonly [string, JsonValue]): boolean {
  const lower = name.toLowerCase();
  const omitted: readonly string[] = members.headers.omitted;
  return !omitted.includes(lower) && !(lower === members.headers.json_type && String(value).toLowerCase().startsWith(members.headers.json_value));
}

export function shownHeaders(headers: unknown): JsonObject {
  const shown = isObject(headers) ? Object.fromEntries(Object.entries(headers).filter(shownHeader)) : {};
  return Object.keys(shown).length ? { [sections.headers]: shown } : {};
}

export function writeRequest(write: PendingWrite, item: RunItemView | undefined): JsonObject {
  const display = write.shown ?? write.composed.display;
  return { ...(item === undefined || item.name.length === 0 ? {} : { item: item.name }), ...(item?.identity === undefined ? {} : { id: json(item.identity) }), method: json(display.method), url: json(display.url), ...(display.body === undefined ? {} : { body: json(display.body) }), ...shownHeaders(display.headers) };
}

export function pageBytes(run: RunView): number {
  return run.recordRun === undefined ? limits.file_batch.manifest_page_bytes : limits.record_batch.manifest_page_bytes;
}

export function bytePage<T>(entries: readonly T[], maxBytes: number): T[] {
  const page: T[] = [];
  let bytes = Buffer.byteLength(JSON.stringify(page));
  for (const entry of entries) {
    const length = Buffer.byteLength(JSON.stringify(entry)) + 1;
    if (bytes + length > maxBytes) {
      if (page.length === 0) page.push(entry);
      break;
    }
    bytes += length;
    page.push(entry);
  }
  return page;
}

export function reviewedRequest(run: RunView, write: ReviewedWrite): JsonObject {
  const item = runsOnce(run, write.step) ? undefined : run.items?.[write.item];
  return {
    step: write.step, ...(item === undefined ? {} : { item: item.name, id: item.identity! }),
    ...write.request, files: [...write.files], request_sha256: write.review_sha256,
    ...(write.after === undefined ? {} : { after: [...write.after] }),
    ...(write.accepted_only === undefined ? {} : { [sections.starts_work]: true }),
  };
}

export function reviewedRecordRequest(run: RunView, write: ReviewedWrite, paging: boolean): JsonObject {
  const item = runsOnce(run, write.step) ? undefined : run.items?.[write.item];
  return {
    ...(item === undefined || item.name.length === 0 ? {} : { item: item.name }),
    ...(item?.identity === undefined ? {} : { id: item.identity }),
    ...(item?.setRef ? { set: item.setRef } : {}),
    ...(item === undefined ? {} : { request_item: item.index, ...(item.batch === undefined ? {} : { record_count: item.batch.records.length }) }),
    ...(item?.outer === undefined ? {} : { parent: { name: item.outer.name, id: item.outer.identity } }),
    ...write.request, request_sha256: write.review_sha256,
    ...(write.files.length ? { files: [...write.files] } : {}),
    ...(paging && write.after !== undefined ? { after: [...write.after] } : {}),
  };
}

export function kinView(run: RunView, read: ListRead, selection: Selection): JsonObject {
  const verification = selection.unverified?.length ? { unverified: json(selection.unverified), unverified_reason: texts.unverified_conditions } : {};
  const uncertainty = selection.undecided === undefined ? {} : { undecided: selection.undecided.length, undecided_names: capped(selection.undecided) };
  if (read.in_kind === undefined) return { ...verification, ...uncertainty };
  const only = selection.records.map((record, index) => origin(run, record) === undefined ? undefined : selection.names[index] ?? "").filter((name): name is string => name !== undefined);
  const reports = run.recordRun === undefined ? read.in_kind : bytePage(capped(read.in_kind), pageBytes(run));
  return {
    ...verification, in_kind: json(reports), in_kind_complete: kinComplete(read),
    ...(reports.length < read.in_kind.length ? { in_kind_reports: read.in_kind.length } : {}),
    selected_in_kind_only: only.length, ...(only.length ? { in_kind_only_names: capped(only) } : {}),
    ...uncertainty,
  };
}

export function outsideView(selection: Selection): JsonObject {
  return selection.outside_list === undefined ? {} : { outside_list: json(selection.outside_list) };
}

export function withheldView(run: RunView): JsonObject {
  if (!run.withheld.length) return {};
  const shown = capped(run.withheld);
  const rows = table(shown.map((entry) => ({ [sections.name]: entry.name, [members.table_keys.id]: entry.id, [sections.found_through]: entry.found_through })), members.tables.withheld, members.table_keys.id) ?? {};
  return { [sections.withheld]: { [members.error.reason]: run.withheld[0]!.reason, ...rows, ...(shown.length < run.withheld.length ? { [sections.count]: run.withheld.length } : {}) } };
}

function sentenceContext(run: RunView): SentenceContext {
  return { steps: run.plan.steps, selections: run.selections };
}

function absentSelected(selection: Selection, records: string, condition: SetCondition): string {
  const adds = excludesValues(condition.alternatives?.operator) || condition.or_absent === true || testReadings(condition).some((reading) => reading.kind === "absent");
  if (!adds) return "";
  const without = selection.records.filter((record) => memberValues(record, records, condition.member).every((value) => value === undefined || value === null)).length;
  return interleave(texts.condition_says.absent_count, [String(without), String(selection.records.length)]);
}

function selectedSays(run: RunView, records: string, where: readonly SetCondition[], selection: Selection | undefined): string[] {
  return where.map((condition) => conditionSays(sentenceContext(run), records, condition) + (selection === undefined ? "" : absentSelected(selection, records, condition)));
}

export function ownReadAs(run: RunView): ReadAs {
  return run.plan.steps.flatMap((step) => (step.own ?? []).map((entry) => [entry.ref, selectedSays(run, entry.source[KEYS.records], entry.where, run.selections.get(entry.key))] as const));
}

export function setReadAs(run: RunView, set?: PlanSet): ReadAs {
  const within = set === undefined ? undefined : [...set.ancestors ?? [], ...(set.outer === undefined ? [] : [set.outer]), set.ref];
  return setConditions(run.plan).filter((stated) => within === undefined || within.includes(stated.ref)).map((stated) => [stated.ref, selectedSays(run, stated.records, stated.where, run.selections.get(stated.ref))] as const);
}

export function conditionsReadAs(run: RunView, set = run.plan.set): JsonObject {
  return conditionsView(setReadAs(run, set));
}
