import { catalogConfig, executionConfig, isObject, type JsonObject, type JsonValue } from "@spotultra/server-core";
import { roles, type PlanStep } from "../planning/index.js";
import { itemOutcomes, recordState, settled } from "./progress.js";
import { selectionRefs, sourceRef, runsOnce } from "./run-facts.js";
import { targetsOf } from "./target-evidence.js";
import { runsConfig } from "./config.js";
import type { PendingWrite, RecordRun, ReviewedWrite, RunItem, RunState } from "./types.js";

const { limits, members, texts } = runsConfig;
const invoked = executionConfig.invoke.statuses;
const effects = catalogConfig.effects;
const ending: readonly string[] = [invoked.accepted];
const reasonMembers: readonly string[] = [members.error.code, members.error.error_code, members.error.error_message, members.error.detail];

export type Targets = ReadonlyMap<unknown, JsonObject>;
const recordTargets = new WeakMap<RecordRun, Targets>();

export function json(value: unknown): JsonValue {
  return value as JsonValue;
}

export function capped<T>(values: readonly T[]): T[] {
  return values.slice(0, limits.max_names);
}

export function readOnly(run: RunState): boolean {
  return !run.plan.steps.some((step) => step.role === roles.goal && step.effect === effects.write);
}

export function worded(run: RunState, text: string): string {
  if (!readOnly(run)) return text;
  let said = text;
  for (const pair of texts.read_wording) said = said.split(pair.of_a_write).join(pair.of_a_read);
  return said;
}

export function setTargets(run: RunState): Targets {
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

function itemTarget(targets: Targets, item: RunItem): JsonObject {
  const target = item.record === undefined ? undefined : targets.get(item.record);
  if (target === undefined) return {};
  const { name: _name, ...facts } = target;
  return facts;
}

export function origin(run: RunState, record: unknown): string | undefined {
  return record !== null && typeof record === "object" ? run.origins.get(record)?.operation : undefined;
}

function returnedView(item: RunItem): JsonObject {
  const returned = [...item.steps.entries()].flatMap(([step, result]) => (result.returned ?? []).map((entry) => ({ step, for: entry.ref, value: entry.value })));
  return returned.length ? { returned } : {};
}

export function pendingItem(run: RunState, write: PendingWrite): RunItem | undefined {
  return runsOnce(run, write.step) ? undefined : (run.items ?? []).find((item) => item.index === write.item);
}

export function repeatedSteps(run: RunState): PlanStep[] {
  const items = run.items ?? [];
  if (items.length <= limits.singular && !run.plan.sets) return [];
  return run.plan.steps.filter((step) => step.role === roles.goal && step.effect === effects.read && !runsOnce(run, step.key) && items.some((item) => item.steps.get(step.key)?.records !== undefined));
}

export function itemView(run: RunState, item: RunItem, targets: Targets, reads?: ReadonlyMap<RunItem, JsonObject[]>): JsonObject {
  const notes = [...item.steps.values()].map((result) => result.note).filter((note): note is string => note !== undefined).map((note) => worded(run, note));
  const tokens = [...item.steps.values()].map((result) => result.handle_tokens).filter((entry) => entry !== undefined);
  const errorsSeen = [...item.steps.entries()].filter(([, result]) => result.error !== undefined).map(([step, result]) => ({ step, http_status: result.http_status ?? null, error: json(result.error) }));
  const failures = reasons(item);
  const answered = [...item.steps.entries()].flatMap(([step, result]) => {
    const response = result.result?.response;
    const headers = isObject(response) && isObject(response.headers) ? response.headers : {};
    const absent = isObject(response) && Array.isArray(response.headers_not_sent) ? response.headers_not_sent : [];
    return ending.includes(result.outcome) && (Object.keys(headers).length || absent.length) ? [{ step, http_status: result.http_status ?? null, ...(Object.keys(headers).length ? { headers: json(headers) } : {}), ...(absent.length ? { headers_not_sent: json(absent) } : {}) }] : [];
  });
  return {
    ...(item.setRef ? { set: item.setRef } : {}), ...(item.name.length ? { item: item.name } : {}), ...itemTarget(targets, item), outcomes: itemOutcomes(run, item), ...returnedView(item),
    ...(reads?.get(item) === undefined ? {} : { reads: reads.get(item)! }),
    ...(notes.length ? { notes } : {}), ...(tokens.length ? { handle_tokens: json(Object.assign({}, ...tokens)) } : {}), ...(errorsSeen.length ? { errors: errorsSeen } : {}), ...(failures.length ? { failures } : {}), ...(answered.length ? { accepted: answered } : {}),
  };
}

function reasons(item: RunItem): JsonObject[] {
  return [...item.steps.entries()].flatMap(([step, result]) => {
    if (result.outcome === invoked.completed) return [];
    const reported = result.result?.operation_error;
    const source = result.error ?? (isObject(reported) ? reported : undefined);
    if (source === undefined) return [];
    const stated = Object.fromEntries(reasonMembers.filter((member) => source[member] !== undefined).map((member) => [member, json(source[member])]));
    return [{ step, ...(result.http_status === undefined ? {} : { http_status: result.http_status }), ...stated }];
  });
}

export function unfinished(run: RunState, item: RunItem, targets: Targets): JsonObject | undefined {
  const outcomes = itemOutcomes(run, item);
  const state = recordState(outcomes);
  if (settled(state)) return undefined;
  const notes = [...new Set([...item.steps.values()].map((result) => result.note).filter((note): note is string => note !== undefined))];
  const failures = reasons(item);
  return { item: item.name, ...(item.setRef ? { set: item.setRef } : {}), ...itemTarget(targets, item), state, outcomes, ...(notes.length ? { notes } : {}), ...(failures.length ? { failures } : {}) };
}

export function writeRequest(write: PendingWrite, item: RunItem | undefined): JsonObject {
  const display = write.composed.display;
  return { ...(item === undefined || item.name.length === 0 ? {} : { item: item.name }), ...(item?.identity === undefined ? {} : { id: json(item.identity) }), method: json(display.method), url: json(display.url), ...(display.body === undefined ? {} : { body: json(display.body) }), ...(isObject(display.headers) && Object.keys(display.headers).length ? { headers: json(display.headers) } : {}) };
}

export function pageBytes(run: RunState): number {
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

export function reviewedRequest(run: RunState, write: ReviewedWrite): JsonObject {
  const item = runsOnce(run, write.step) ? undefined : run.items?.[write.item];
  return {
    step: write.step, ...(item === undefined ? {} : { item: item.name, id: item.identity! }),
    ...write.request, files: [...write.files], request_sha256: write.review_sha256,
    ...(write.after === undefined ? {} : { after: [...write.after] }),
    ...(write.accepted_only === undefined ? {} : { starts_work: texts.starts_work }),
  };
}

export function reviewedRecordRequest(run: RunState, write: ReviewedWrite, paging: boolean): JsonObject {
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
