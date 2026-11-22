import { setTimeout as sleep } from "node:timers/promises";
import { isObject, type JsonObject } from "@spotultra/server-core";
import { itemFolder, jsonFile, places } from "../layout/paths.js";
import { body, lifecycleDelay, list, read, withCall, write, type Call } from "../operations/call.js";
import { operationsConfig } from "../operations/config.js";
import { type ConfiguredOperation, operationFor, operations, slotValues } from "../operations/table.js";
import { errors, stepError } from "../shared/errors.js";
import { fileAnswer } from "../work/answers.js";
import { completed, failed, requireSubject, uncertain, type Ends, type Final, type Resume, type StepContext } from "../work/steps.js";
import { failure, isPersonal, target, type Target } from "./common.js";
import { toolsConfig } from "./config.js";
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

async function fileRun(step: StepContext, on: Target, entry: JsonObject): Promise<void> {
  const status = entry[settings.status_member] ?? null;
  const done = status === settings.completed_status || !ended(entry);
  const inItem = [...places.refresh_runs, jsonFile(String(idOf(entry)))];
  await fileAnswer(step, inItem, [...itemFolder(requireSubject(step), on.item), ...inItem], {
    answer: { status, id: idOf(entry) ?? null, requestId: entry[settings.request_id_member] ?? null, error: done ? null : entry[settings.error_member] ?? null },
  });
}

function history(personal: boolean): ConfiguredOperation {
  return operationFor(operations.refresh_history, personal);
}

async function waitRefresh(step: StepContext, call: Call, on: Target, personal: boolean, requestId: unknown, after: unknown): Promise<Final> {
  const operation = history(personal);
  for (;;) {
    await sleep(lifecycleDelay());
    const answer = await read(call, operation, slotValues(operation, { ...on, top: settings.history_top }));
    if (!answer.ok) return endOf(answer);
    const own = ownRefresh(await list(answer), requestId, after);
    if (own === undefined) continue;
    await fileRun(step, on, own);
    if (ended(own)) return completed({ status: own[settings.status_member] as string });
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

export async function refreshModel(step: StepContext): Promise<Final> {
  const on = target(step);
  return withCall(step.environment, undefined, async (call) => {
    const personal = await isPersonal(call, on.workspace);
    if (!await refreshable(call, on, personal)) return completed({ status: settings.not_refreshable.status });
    const latest = await read(call, history(personal), slotValues(history(personal), { ...on, top: settings.latest_top }));
    if (!latest.ok) failure(latest);
    const newest = (await list(latest)).find(isObject);
    const last = newest === undefined ? null : idOf(newest) ?? null;
    await step.record({ last_refresh_id: last as JsonObject[string] });
    const start = operationFor(operations.start_refresh, personal);
    const answer = await write(call, start, slotValues(start, { ...on, notify: operationsConfig.refresh_body.notify }));
    if (!answer.ok) return answer.document.http_status === operationsConfig.daily_refresh_limit_status ? failed(stepError(errors.daily_refresh_limit)) : endOf(answer);
    const response = answer.document.response;
    const requestId = headerOf(isObject(response) ? response.headers : undefined);
    await step.record({ request_id: requestId });
    return waitRefresh(step, call, on, personal, requestId, last);
  });
}

export async function settleRefresh(step: StepContext, ends: Ends): Promise<Final | Resume> {
  const handle = step.handle();
  if (handle.last_refresh_id === undefined) return failed(ends.not_made);
  const on = target(step);
  return withCall(step.environment, undefined, async (call): Promise<Final | Resume> => {
    const personal = await isPersonal(call, on.workspace);
    const answer = await read(call, history(personal), slotValues(history(personal), { ...on, top: settings.history_top }));
    if (!answer.ok) return uncertain(ends.unknown);
    const wait: Resume = { resume: async (resumed) => withCall(resumed.environment, undefined, async (again) => waitRefresh(resumed, again, on, personal, handle.request_id, handle.last_refresh_id)) };
    const own = ownRefresh(await list(answer), handle.request_id, handle.last_refresh_id);
    if (own === undefined) return ends.unseen({}, wait);
    await fileRun(step, on, own);
    if (ended(own)) return completed({ status: own[settings.status_member] as string });
    return wait;
  });
}
