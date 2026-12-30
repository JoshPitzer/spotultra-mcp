import { digestHex, executionConfig, isObject, type JsonObject, type JsonValue } from "@spotultra/server-core";
import { itemFolder, jsonFile, places } from "../layout/paths.js";
import { body, read, withCall, write, type Call } from "../operations/call.js";
import { operationsConfig } from "../operations/config.js";
import type { RefreshPolicy } from "../operations/refresh-policy.js";
import { operationFor, slotValues } from "../operations/table.js";
import { errors, refuse, stepError } from "../shared/errors.js";
import { fileAnswer } from "../work/answers.js";
import { workConfig } from "../work/config.js";
import { completed, failed, requireSubject, uncertain, type Ends, type Final, type Resume, type StepContext } from "../work/steps.js";
import { failure, isPersonal, target, type Target } from "./common.js";
import { refreshable } from "./model-refreshability.js";
import { errorCode } from "./codes.js";
import { endOf } from "./ends.js";

const { status_read: statusRead } = executionConfig.results;

interface RefreshHandle {
  readonly last_refresh_id?: JsonValue;
  readonly empty_history?: boolean;
  readonly request_id?: JsonValue;
  readonly matched_id?: number;
  readonly full_after?: JsonValue;
  readonly full_request_id?: JsonValue;
  readonly full_matched_id?: number;
}

interface Tracking {
  readonly full: boolean;
  readonly after: JsonValue;
  readonly empty: boolean;
  readonly requestId: JsonValue | undefined;
  readonly matched?: number | undefined;
}

type Ending = { readonly entry: JsonObject } | { readonly final: Final };
type Begun = { readonly requestId: string | null } | { readonly final: Final };

function numeric(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function ownRefresh(policy: RefreshPolicy, records: readonly JsonObject[], track: Tracking): JsonObject | null | undefined {
  const { history: fields, correlation } = policy;
  const { requestId, matched, after } = track;
  let candidates: readonly JsonObject[];
  if (requestId != null) {
    if (typeof requestId !== "string" || !requestId.trim()) return null;
    candidates = records.filter(record => {
      const id = record[fields.request_id];
      return typeof id === "string" && (correlation.case_sensitive ? id === requestId : id.toLowerCase() === requestId.toLowerCase());
    });
  } else if (matched !== undefined) {
    if (!numeric(matched)) return null;
    candidates = records.filter(record => record[fields.id] === matched);
  } else {
    if (!correlation.fallback || (!numeric(after) && !track.empty)) return null;
    const eligible = track.full ? correlation.full_types : correlation.plain_types;
    const newer: JsonObject[] = [];
    let covered = records.length < fields.top;
    for (const record of records) {
      const id = record[fields.id];
      if (!numeric(id)) return null;
      if (numeric(after) && id <= after) { covered = true; continue; }
      const type = record[fields.refresh_type];
      if (typeof type !== "string") return null;
      if (eligible.includes(type)) newer.push(record);
    }
    if (!covered) return null;
    candidates = newer;
  }
  return candidates.length > 1 ? null : candidates[0];
}

async function fileRun(step: StepContext, on: Target, entry: JsonObject, failureState: boolean): Promise<void> {
  const policy = step.environment.refreshPolicy;
  const { history: fields } = policy;
  const id = entry[fields.id];
  const requestId = entry[fields.request_id] ?? null;
  const error = failureState ? entry[fields.exception] ?? null : null;
  const key = numeric(id) ? String(id) : digestHex(String(requestId));
  const inItem = [...places.refresh_runs, jsonFile(key)];
  await fileAnswer(step, inItem, [...itemFolder(requireSubject(step), on.item), ...inItem], {
    answer: { status: entry[policy.completion.state_path] ?? null, id: numeric(id) ? id : null, requestId, error, error_code: errorCode(error, policy.error_code_members, step.environment.policies.diagnostics) },
  });
}

async function history(call: Call, on: Target, personal: boolean, policy: RefreshPolicy, top: number) {
  const operation = operationFor(call.operations.refresh_history, personal);
  const answer = await read(call, operation, slotValues(operation, { ...on, top }));
  if (!answer.ok) return { answer };
  const data = await body(call, answer);
  const rows = isObject(data) ? data[policy.history.collection] : undefined;
  return { answer, records: Array.isArray(rows) && rows.every(isObject) ? rows : undefined };
}

async function observe(step: StepContext, on: Target, personal: boolean, track: Tracking, rows: readonly JsonObject[]) {
  const policy = step.environment.refreshPolicy;
  const entry = ownRefresh(policy, rows, track);
  if (!entry) return entry;
  const state = policy.variant(personal).classify(entry);
  if (state === "unknown") return null;
  const id = entry[policy.history.id];
  if (track.requestId == null && track.matched === undefined && numeric(id)) {
    await step.record(track.full ? { full_matched_id: id } : { matched_id: id });
  }
  await fileRun(step, on, entry, state === "failed");
  return { entry, pending: state === "pending", track: track.requestId == null && numeric(id) ? { ...track, matched: id } : track };
}

async function awaitRun(step: StepContext, call: Call, on: Target, personal: boolean, track: Tracking): Promise<Ending> {
  const policy = step.environment.refreshPolicy;
  const seconds = policy.variant(personal).poll_delay_seconds;
  let waited = 0;
  for (;;) {
    const delay = seconds === undefined ? call.polling.delay() : seconds * workConfig.second_ms;
    await call.sleep(delay);
    waited += delay;
    const { answer, records } = await history(call, on, personal, policy, policy.history.top);
    if (!answer.ok) return { final: endOf(answer) };
    const found = records && await observe(step, on, personal, track, records);
    if (!records || found === null) return { final: uncertain(stepError(errors.uncertain)) };
    if (!found) {
      if (waited >= workConfig.refresh_unmatched_wait_ms) return { final: uncertain(stepError(errors.uncertain)) };
      continue;
    }
    if (!found.pending) return { entry: found.entry };
    waited = 0;
    track = found.track;
  }
}

function fullTables(step: StepContext): readonly string[] {
  const key = operationsConfig.arguments.full_tables;
  const tables = step.args[key];
  if (tables === undefined) return [];
  if (!Array.isArray(tables) || !tables.every((table) => typeof table === "string" && table.length > 0)) refuse(errors.input_invalid, key);
  return tables as string[];
}

function finished(policy: RefreshPolicy, entry: JsonObject, tables: readonly string[]): Final {
  return completed({ status: entry[policy.completion.state_path] as string, ...(tables.length ? { full_tables: [...tables] } : {}) });
}

async function begin(call: Call, on: Target, personal: boolean, policy: RefreshPolicy, values: Readonly<Record<string, unknown>>, reported = true): Promise<Begun> {
  const start = operationFor(call.operations.start_refresh, personal);
  const answer = await write(call, start, slotValues(start, { ...on, ...values }), undefined, true);
  const accepted = answer.ok || answer.in_progress;
  if (!accepted && !reported && answer.document.http_status === policy.not_refreshable.refused_status) return { final: completed({ status: policy.not_refreshable.status }) };
  if (!accepted) return { final: answer.document.http_status === policy.daily_refresh_limit_status ? failed(stepError(errors.daily_refresh_limit)) : endOf(answer) };
  const status = answer.document[statusRead.member];
  const inputs = isObject(status) ? status[statusRead.input] : undefined;
  const id = isObject(inputs) ? inputs[policy.variant(personal).request_id_slot] : undefined;
  return { requestId: typeof id === "string" && id.trim() ? id : null };
}

async function fullRefresh(step: StepContext, call: Call, on: Target, personal: boolean, tables: readonly string[], after: JsonValue): Promise<Final> {
  const policy = step.environment.refreshPolicy;
  const words = policy.request.full;
  await step.record({ full_after: after } satisfies RefreshHandle);
  const begun = await begin(call, on, personal, policy, { type: words.type, apply_policy: words.apply_policy, objects: tables.map(table => ({ [words.table]: table })) });
  if ("final" in begun) return begun.final;
  await step.record({ full_request_id: begun.requestId } satisfies RefreshHandle);
  const ending = await awaitRun(step, call, on, personal, { full: true, after, empty: false, requestId: begun.requestId });
  return "final" in ending ? ending.final : finished(policy, ending.entry, tables);
}

async function afterPlain(step: StepContext, call: Call, on: Target, personal: boolean, tables: readonly string[], entry: JsonObject): Promise<Final> {
  const policy = step.environment.refreshPolicy;
  if (!tables.length || policy.variant(personal).classify(entry) !== "succeeded") return finished(policy, entry, []);
  return fullRefresh(step, call, on, personal, tables, entry[policy.history.id] ?? null);
}

export async function refreshModel(step: StepContext): Promise<Final> {
  const on = target(step);
  const tables = fullTables(step);
  const policy = step.environment.refreshPolicy;
  return withCall(step.environment, undefined, async (call) => {
    const personal = await isPersonal(call, on.workspace);
    const reported = await refreshable(call, on, personal, policy);
    let last: JsonValue = null;
    let empty = false;
    if (reported) {
      const { answer, records } = await history(call, on, personal, policy, policy.history.latest_top);
      if (!answer.ok) failure(answer);
      if (!records) return uncertain(stepError(errors.uncertain));
      empty = records.length === 0;
      last = records[0]?.[policy.history.id] ?? null;
    }
    await step.record({ last_refresh_id: last, ...(empty ? { empty_history: true } : {}) } satisfies RefreshHandle);
    const begun = await begin(call, on, personal, policy, { notify: policy.request.notify }, reported);
    if ("final" in begun) return begun.final;
    await step.record({ request_id: begun.requestId } satisfies RefreshHandle);
    const ending = await awaitRun(step, call, on, personal, { full: false, after: last, empty, requestId: begun.requestId });
    return "final" in ending ? ending.final : afterPlain(step, call, on, personal, tables, ending.entry);
  });
}

export async function settleRefresh(step: StepContext, ends: Ends): Promise<Final | Resume> {
  const handle: RefreshHandle = step.handle();
  if (handle.last_refresh_id === undefined) return failed(ends.not_made);
  const on = target(step);
  const tables = fullTables(step);
  const policy = step.environment.refreshPolicy;
  const full = handle.full_after !== undefined;
  const track: Tracking = {
    full, after: full ? handle.full_after! : handle.last_refresh_id, empty: !full && handle.empty_history === true,
    requestId: full ? handle.full_request_id : handle.request_id,
    matched: full ? handle.full_matched_id : handle.matched_id,
  };
  return withCall(step.environment, undefined, async (call): Promise<Final | Resume> => {
    const personal = await isPersonal(call, on.workspace);
    const { records } = await history(call, on, personal, policy, policy.history.top);
    if (!records) return uncertain(ends.unknown);
    const found = await observe(step, on, personal, track, records);
    if (found === null) return uncertain(ends.unknown);
    const wait: Resume = {
      resume: async resumed => withCall(resumed.environment, undefined, async again => {
        const ending = await awaitRun(resumed, again, on, personal, found?.track ?? track);
        if ("final" in ending) return ending.final;
        return full ? finished(policy, ending.entry, tables) : afterPlain(resumed, again, on, personal, tables, ending.entry);
      }),
    };
    if (!found) return track.requestId != null || track.matched !== undefined ? wait : ends.unseen({}, wait);
    if (found.pending) return wait;
    if (full || !tables.length || policy.variant(personal).classify(found.entry) !== "succeeded") return finished(policy, found.entry, full ? tables : []);
    return { resume: async resumed => withCall(resumed.environment, undefined, async again => afterPlain(resumed, again, on, personal, tables, found.entry)) };
  });
}
