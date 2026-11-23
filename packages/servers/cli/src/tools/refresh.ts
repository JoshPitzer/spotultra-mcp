import { setTimeout as sleep } from "node:timers/promises";
import { isObject, type JsonObject, type JsonValue } from "@spotultra/server-core";
import { itemFolder, jsonFile, places } from "../layout/paths.js";
import { body, lifecycleDelay, list, read, withCall, write, type Call } from "../operations/call.js";
import { operationsConfig } from "../operations/config.js";
import { type ConfiguredOperation, operationFor, operations, slotValues } from "../operations/table.js";
import { errors, refuse, stepError } from "../shared/errors.js";
import { fileAnswer, readOptionalRequest } from "../work/answers.js";
import { completed, failed, requireSubject, uncertain, type Ends, type Final, type Resume, type StepContext } from "../work/steps.js";
import { failure, isPersonal, target, type Target } from "./common.js";
import { toolsConfig } from "./config.js";
import { errorCode } from "./codes.js";
import { endOf } from "./ends.js";

const settings = toolsConfig.refresh;

function idOf(entry: JsonObject): unknown {
  return entry[settings.id_member];
}

export function ownRefresh(entries: readonly unknown[], requestId: unknown, after: unknown): JsonObject | undefined {
  const records = entries.filter(isObject);
  if (typeof requestId === "string" && requestId.length) {
    const match = records.find((entry) => String(entry[settings.request_id_member] ?? "").toLowerCase() === requestId.toLowerCase());
    if (match !== undefined) return match;
  }
  const newer = records.filter((entry) => Number.isInteger(idOf(entry)) && (typeof after !== "number" || (idOf(entry) as number) > after));
  return newer.sort((left, right) => (idOf(left) as number) - (idOf(right) as number))[0];
}

function ended(entry: JsonObject): boolean {
  const status = entry[settings.status_member];
  return typeof status === "string" && !settings.pending_statuses.includes(status);
}

interface RefreshRun {
  readonly status: JsonValue;
  readonly id: unknown;
  readonly requestId: JsonValue;
  readonly error: JsonValue;
  readonly error_code: string | null;
}

async function fileRun(step: StepContext, on: Target, entry: JsonObject): Promise<void> {
  const status = entry[settings.status_member] ?? null;
  const done = status === settings.completed_status || !ended(entry);
  const error = done ? null : entry[settings.error_member] ?? null;
  const inItem = [...places.refresh_runs, jsonFile(String(idOf(entry)))];
  await fileAnswer(step, inItem, [...itemFolder(requireSubject(step), on.item), ...inItem], {
    answer: { status, id: idOf(entry) ?? null, requestId: entry[settings.request_id_member] ?? null, error, error_code: errorCode(error, settings.error_code_members) } satisfies RefreshRun,
  });
}

function history(personal: boolean): ConfiguredOperation {
  return operationFor(operations.refresh_history, personal);
}

type Ending = { readonly entry: JsonObject } | { readonly final: Final };
type Begun = { readonly requestId: string | null } | { readonly final: Final };

interface RefreshHandle {
  readonly last_refresh_id?: JsonValue;
  readonly request_id?: JsonValue;
  readonly full_after?: JsonValue;
  readonly full_request_id?: JsonValue;
}

interface RefreshValues {
  readonly status: string;
  readonly full_tables?: readonly string[];
}

async function awaitRun(step: StepContext, call: Call, on: Target, personal: boolean, requestId: unknown, after: unknown): Promise<Ending> {
  const operation = history(personal);
  for (;;) {
    await sleep(lifecycleDelay());
    const answer = await read(call, operation, slotValues(operation, { ...on, top: settings.history_top }));
    if (!answer.ok) return { final: endOf(answer) };
    const own = ownRefresh(await list(answer), requestId, after);
    if (own === undefined) continue;
    await fileRun(step, on, own);
    if (ended(own)) return { entry: own };
  }
}

function headerOf(headers: unknown): string | null {
  if (!isObject(headers)) return null;
  const found = settings.request_id_headers.map((name) => headers[name]).find((value): value is string => typeof value === "string" && value.length > 0);
  return found ?? null;
}

async function refreshable(call: Call, on: Target, personal: boolean): Promise<boolean> {
  const operation = operationFor(operations.read_model, personal);
  const answer = await read(call, operation, slotValues(operation, on));
  if (!answer.ok) failure(answer);
  const model = await body(answer);
  return !(isObject(model) && model[settings.not_refreshable.member] === settings.not_refreshable.value);
}

async function fullTables(step: StepContext): Promise<readonly string[]> {
  const request = await readOptionalRequest(step);
  if (request === undefined) return [];
  const key = operationsConfig.request_keys.full_tables;
  const tables = request[key];
  if (!Array.isArray(tables) || !tables.every((table) => typeof table === "string" && table.length > 0)) refuse(errors.request_invalid, key);
  return tables as string[];
}

function completedRun(entry: JsonObject): boolean {
  return entry[settings.status_member] === settings.completed_status;
}

function finished(entry: JsonObject, tables: readonly string[]): Final {
  return completed({ status: entry[settings.status_member] as string, ...(tables.length ? { full_tables: [...tables] } : {}) } satisfies RefreshValues);
}

async function begin(call: Call, on: Target, personal: boolean, values: Readonly<Record<string, unknown>>, reported = true): Promise<Begun> {
  const start = operationFor(operations.start_refresh, personal);
  const answer = await write(call, start, slotValues(start, { ...on, ...values }));
  if (!answer.ok && !reported && answer.document.http_status === settings.not_refreshable.refused_status) return { final: completed({ status: settings.not_refreshable.status } satisfies RefreshValues) };
  if (!answer.ok) return { final: answer.document.http_status === operationsConfig.daily_refresh_limit_status ? failed(stepError(errors.daily_refresh_limit)) : endOf(answer) };
  const response = answer.document.response;
  return { requestId: headerOf(isObject(response) ? response.headers : undefined) };
}

async function fullRefresh(step: StepContext, call: Call, on: Target, personal: boolean, tables: readonly string[], after: unknown): Promise<Final> {
  const words = operationsConfig.refresh_body.full;
  await step.record({ full_after: after as JsonObject[string] } satisfies RefreshHandle);
  const begun = await begin(call, on, personal, { type: words.type, apply_policy: words.apply_policy, objects: tables.map((table) => ({ [words.table]: table })) });
  if ("final" in begun) return begun.final;
  await step.record({ full_request_id: begun.requestId } satisfies RefreshHandle);
  const ending = await awaitRun(step, call, on, personal, begun.requestId, after);
  return "final" in ending ? ending.final : finished(ending.entry, tables);
}

async function afterPlain(step: StepContext, call: Call, on: Target, personal: boolean, tables: readonly string[], entry: JsonObject): Promise<Final> {
  if (!tables.length || !completedRun(entry)) return finished(entry, []);
  return fullRefresh(step, call, on, personal, tables, idOf(entry));
}

async function newestRefresh(call: Call, on: Target, personal: boolean): Promise<unknown> {
  const latest = await read(call, history(personal), slotValues(history(personal), { ...on, top: settings.latest_top }));
  if (!latest.ok) failure(latest);
  const newest = (await list(latest)).find(isObject);
  return newest === undefined ? null : idOf(newest) ?? null;
}

export async function refreshModel(step: StepContext): Promise<Final> {
  const on = target(step);
  const tables = await fullTables(step);
  return withCall(step.environment, undefined, async (call) => {
    const personal = await isPersonal(call, on.workspace);
    const reported = await refreshable(call, on, personal);
    const last = reported ? await newestRefresh(call, on, personal) : null;
    await step.record({ last_refresh_id: last as JsonObject[string] } satisfies RefreshHandle);
    const begun = await begin(call, on, personal, { notify: operationsConfig.refresh_body.notify }, reported);
    if ("final" in begun) return begun.final;
    await step.record({ request_id: begun.requestId } satisfies RefreshHandle);
    const ending = await awaitRun(step, call, on, personal, begun.requestId, last);
    return "final" in ending ? ending.final : afterPlain(step, call, on, personal, tables, ending.entry);
  });
}

export async function settleRefresh(step: StepContext, ends: Ends): Promise<Final | Resume> {
  const handle: RefreshHandle = step.handle();
  if (handle.last_refresh_id === undefined) return failed(ends.not_made);
  const on = target(step);
  const tables = await fullTables(step);
  const full = handle.full_after !== undefined;
  const requestId = full ? handle.full_request_id : handle.request_id;
  const after = full ? handle.full_after : handle.last_refresh_id;
  return withCall(step.environment, undefined, async (call): Promise<Final | Resume> => {
    const personal = await isPersonal(call, on.workspace);
    const answer = await read(call, history(personal), slotValues(history(personal), { ...on, top: settings.history_top }));
    if (!answer.ok) return uncertain(ends.unknown);
    const settled = async (again: Call, resumed: StepContext, entry: JsonObject): Promise<Final> => (full ? finished(entry, tables) : afterPlain(resumed, again, on, personal, tables, entry));
    const wait: Resume = {
      resume: async (resumed) =>
        withCall(resumed.environment, undefined, async (again) => {
          const ending = await awaitRun(resumed, again, on, personal, requestId, after);
          return "final" in ending ? ending.final : settled(again, resumed, ending.entry);
        }),
    };
    const own = ownRefresh(await list(answer), requestId, after);
    if (own === undefined) return ends.unseen({}, wait);
    await fileRun(step, on, own);
    if (!ended(own)) return wait;
    if (full || !tables.length || !completedRun(own)) return finished(own, full ? tables : []);
    return { resume: async (resumed) => withCall(resumed.environment, undefined, async (again) => fullRefresh(resumed, again, on, personal, tables, idOf(own))) };
  });
}
