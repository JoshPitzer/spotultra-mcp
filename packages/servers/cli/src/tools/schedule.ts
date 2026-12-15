import { isObject, pattern, type JsonObject, type JsonValue } from "@spotultra/server-core";
import { body, read, withCall, write, type Call } from "../operations/call.js";
import { operationsConfig } from "../operations/config.js";
import { operationFor, rolesFor, scheduleRoles, slotValues, type ConfiguredOperation, type ScheduleType } from "../operations/table.js";
import { errors, refuse, type StepError } from "../shared/errors.js";
import { completed, failed, uncertain, type Ends, type Final, type StepContext } from "../work/steps.js";
import { isPersonal, readFor, target, type Target } from "./common.js";
import { fileFailure, fileItem } from "./file-answers.js";
import { refreshable } from "./model-refreshability.js";
import { toolsConfig } from "./config.js";
import { endOf } from "./ends.js";
import { places } from "../layout/paths.js";

const settings = toolsConfig.schedule;
const names = operationsConfig.arguments;
const time = pattern(settings.time);
const kinds = settings.kinds as Readonly<Record<keyof typeof settings.kinds, ScheduleType>>;

interface Schedule {
  readonly times: readonly string[];
  readonly timezone: string;
  readonly days: readonly string[];
}

interface ScheduleHandle {
  readonly sent_schedule?: JsonValue;
  readonly schedule_kind?: JsonValue;
}

interface ScheduleValues {
  readonly schedule: string;
}

export function scheduleOf(args: JsonObject): Schedule {
  if (args[names.time] !== undefined && args[names.times] !== undefined) refuse(errors.schedule_time_conflict);
  const times = args[names.times] === undefined ? [args[names.time] ?? settings.default_time] : args[names.times];
  if (!Array.isArray(times) || !times.length || !times.every((slot): slot is string => typeof slot === "string" && time.test(slot))) refuse(errors.schedule_time_invalid);
  const timezone = args[names.timezone];
  const days = args[names.days] ?? settings.default_days;
  if (typeof timezone !== "string" || !timezone.trim() || !Array.isArray(days) || !days.length || !days.every((day) => typeof day === "string" && settings.days.includes(day))) refuse(errors.schedule_incomplete);
  return { times: [...new Set(times)], timezone, days: [...new Set(days as string[])] };
}

async function scheduleKind(step: StepContext, call: Call, on: Target, personal: boolean): Promise<ScheduleType> {
  return (await refreshable(call, on, personal, step.environment.refreshPolicy)) ? kinds.refreshable : kinds.not_refreshable;
}

export async function readRefreshSchedule(step: StepContext): Promise<Final> {
  const on = target(step);
  return withCall(step.environment, undefined, async (call) => {
    const personal = await isPersonal(call, on.workspace);
    const kind = await scheduleKind(step, call, on, personal);
    const operation = operationFor(rolesFor(call.operations, kind).read, personal);
    const answer = await read(call, operation, slotValues(operation, on));
    if (!answer.ok) return fileFailure(step, on, places.schedule, answer);
    await fileItem(step, on, places.schedule, { answer: await body(call, answer) });
    return completed({ schedule: kind } satisfies ScheduleValues);
  });
}

function sent(values: JsonObject, operation: ConfiguredOperation): JsonObject {
  const members = Object.entries(settings.members).filter(([slot]) => Object.hasOwn(operation.slots, slot) && Object.hasOwn(values, slot));
  return Object.fromEntries(members.map(([slot, member]) => [member, values[slot]!]));
}

function sameSlots(expected: JsonValue | undefined, actual: JsonValue | undefined): boolean {
  if (!Array.isArray(expected) || !Array.isArray(actual)) return false;
  const slots = new Set(actual);
  return slots.size === new Set(expected).size && expected.every((slot) => slots.has(slot));
}

async function verifySchedule(step: StepContext, on: Target, kind: string, asked: JsonObject, actual: unknown, mismatch: StepError): Promise<Final> {
  await fileItem(step, on, places.schedule, { answer: actual });
  const { days, times, timezone, enabled } = settings.members;
  if (!isObject(actual) || !sameSlots(asked[days], actual[days]) || !sameSlots(asked[times], actual[times])
    || asked[timezone] !== actual[timezone] || Object.hasOwn(asked, enabled) && asked[enabled] !== actual[enabled]) return failed(mismatch);
  return completed({ schedule: kind } satisfies ScheduleValues);
}

export async function configureSchedule(step: StepContext): Promise<Final> {
  const on = target(step);
  const schedule = scheduleOf(step.args);
  return withCall(step.environment, undefined, async (call) => {
    const personal = await isPersonal(call, on.workspace);
    const kind = await scheduleKind(step, call, on, personal);
    const roles = rolesFor(call.operations, kind);
    const operation = operationFor(roles.write, personal);
    const values = { days: [...schedule.days], times: [...schedule.times], timezone: schedule.timezone, ...operationsConfig.schedule_body };
    const asked = sent(values, operation);
    await step.record({ schedule_kind: kind, sent_schedule: asked } satisfies ScheduleHandle);
    const answer = await write(call, operation, slotValues(operation, { ...on, ...values }));
    if (!answer.ok) return endOf(answer);
    const readBack = operationFor(roles.read, personal);
    const current = await read(call, readBack, slotValues(readBack, on));
    if (!current.ok) return fileFailure(step, on, places.schedule, current);
    return verifySchedule(step, on, kind, asked, await body(call, current), errors.schedule_mismatch);
  });
}

export async function settleSchedule(step: StepContext, ends: Ends): Promise<Final> {
  const on = target(step);
  const handle: ScheduleHandle = step.handle();
  const asked = handle.sent_schedule;
  const kind = typeof handle.schedule_kind === "string" ? handle.schedule_kind : undefined;
  const roles = kind === undefined ? undefined : scheduleRoles(step.environment.operations, kind);
  if (!isObject(asked) || kind === undefined || roles === undefined) return failed(ends.not_made);
  return withCall(step.environment, undefined, async (call) => {
    const current = await readFor(call, roles.read, on);
    if (!current.ok) return uncertain(ends.unknown);
    return verifySchedule(step, on, kind, asked, await body(call, current), ends.not_made);
  });
}
