import { isObject, type JsonObject, type JsonValue } from "@spotultra/server-core";
import { body, read, withCall, write, type Call } from "../operations/call.js";
import { operationsConfig } from "../operations/config.js";
import { operationFor, slotValues, type ConfiguredOperation } from "../operations/table.js";
import { errors, refuse, type StepError } from "../shared/errors.js";
import { completed, failed, uncertain, type Ends, type Final, type StepContext } from "../work/steps.js";
import { isPersonal, readFor, target, type Target } from "./common.js";
import { fileFailure, fileItem } from "./file-answers.js";
import { refreshable } from "./model-refreshability.js";
import type { SchedulePolicy } from "../operations/schedule-policy.js";
import { endOf } from "./ends.js";
import { places } from "../layout/paths.js";

const names = operationsConfig.arguments;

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

export function scheduleOf(args: JsonObject, policy: SchedulePolicy): Schedule {
  if (args[names.time] !== undefined && args[names.times] !== undefined) refuse(errors.schedule_time_conflict);
  const times = args[names.times] === undefined ? [args[names.time] ?? policy.defaults.time] : args[names.times];
  if (!Array.isArray(times) || !times.length || !times.every((slot): slot is string => typeof slot === "string" && policy.validTime(slot))) refuse(errors.schedule_time_invalid);
  const timezone = args[names.timezone];
  const days = args[names.days] ?? policy.defaults.days;
  if (typeof timezone !== "string" || !timezone.trim() || !Array.isArray(days) || !days.length || !days.every((day) => typeof day === "string" && policy.days.includes(day))) refuse(errors.schedule_incomplete);
  return { times: [...new Set(times)], timezone, days: [...new Set(days as string[])] };
}

async function scheduleRoles(step: StepContext, call: Call, on: Target, personal: boolean) {
  const policy = call.policies.schedule;
  return (await refreshable(call, on, personal, step.environment.refreshPolicy)) ? policy.refreshable : policy.not_refreshable;
}

export async function readRefreshSchedule(step: StepContext): Promise<Final> {
  const on = target(step);
  return withCall(step.environment, undefined, async (call) => {
    const personal = await isPersonal(call, on.workspace);
    const { kind, read: columns } = await scheduleRoles(step, call, on, personal);
    const operation = operationFor(columns, personal);
    const answer = await read(call, operation, slotValues(operation, on));
    if (!answer.ok) return fileFailure(step, on, places.schedule, answer);
    await fileItem(step, on, places.schedule, { answer: await body(call, answer) });
    return completed({ schedule: kind } satisfies ScheduleValues);
  });
}

function sent(values: JsonObject, operation: ConfiguredOperation, policy: SchedulePolicy): JsonObject {
  const members = Object.entries(policy.members).filter(([slot]) => Object.hasOwn(operation.slots, slot) && Object.hasOwn(values, slot));
  return Object.fromEntries(members.map(([slot, member]) => [member, values[slot]!]));
}

function sameSlots(expected: JsonValue | undefined, actual: JsonValue | undefined): boolean {
  if (!Array.isArray(expected) || !Array.isArray(actual)) return false;
  const slots = new Set(actual);
  return slots.size === new Set(expected).size && expected.every((slot) => slots.has(slot));
}

async function verifySchedule(step: StepContext, on: Target, kind: string, asked: JsonObject, actual: unknown, mismatch: StepError): Promise<Final> {
  await fileItem(step, on, places.schedule, { answer: actual });
  const { days, times, timezone, enabled } = step.environment.policies.schedule.members;
  if (!isObject(actual) || !sameSlots(asked[days], actual[days]) || !sameSlots(asked[times], actual[times])
    || asked[timezone] !== actual[timezone] || Object.hasOwn(asked, enabled) && asked[enabled] !== actual[enabled]) return failed(mismatch);
  return completed({ schedule: kind } satisfies ScheduleValues);
}

export async function configureSchedule(step: StepContext): Promise<Final> {
  const on = target(step);
  const policy = step.environment.policies.schedule;
  const schedule = scheduleOf(step.args, policy);
  return withCall(step.environment, undefined, async (call) => {
    const personal = await isPersonal(call, on.workspace);
    const roles = await scheduleRoles(step, call, on, personal);
    const { kind } = roles;
    const operation = operationFor(roles.write, personal);
    const values = { days: [...schedule.days], times: [...schedule.times], timezone: schedule.timezone, enabled: policy.defaults.enabled, notify: policy.defaults.notify };
    const asked = sent(values, operation, policy);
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
  const roles = kind === undefined ? undefined : step.environment.policies.schedule.byKind(kind);
  if (!isObject(asked) || kind === undefined || roles === undefined) return failed(ends.not_made);
  return withCall(step.environment, undefined, async (call) => {
    const current = await readFor(call, roles.read, on);
    if (!current.ok) return uncertain(ends.unknown);
    return verifySchedule(step, on, kind, asked, await body(call, current), ends.not_made);
  });
}
