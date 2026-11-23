import { isObject, pattern, type JsonObject, type JsonValue } from "@spotultra/server-core";
import { body, read, withCall, write, type Call } from "../operations/call.js";
import { operationsConfig } from "../operations/config.js";
import { operationFor, rolesFor, scheduleRoles, slotValues, type ConfiguredOperation, type ScheduleType } from "../operations/table.js";
import { errors, refuse } from "../shared/errors.js";
import { completed, failed, uncertain, type Ends, type Final, type StepContext } from "../work/steps.js";
import { fileFailure, fileItem, isPersonal, readFor, refreshable, target, type Target } from "./common.js";
import { toolsConfig } from "./config.js";
import { endOf } from "./ends.js";
import { places } from "../layout/paths.js";

const settings = toolsConfig.schedule;
const names = operationsConfig.arguments;
const time = pattern(settings.time);
const kinds = settings.kinds as Readonly<Record<keyof typeof settings.kinds, ScheduleType>>;

interface Schedule {
  readonly time: string;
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
  const given = args[names.time] ?? settings.default_time;
  if (typeof given !== "string" || !time.test(given)) refuse(errors.schedule_time_invalid);
  const timezone = args[names.timezone];
  const days = args[names.days] ?? settings.default_days;
  if (typeof timezone !== "string" || !timezone.trim() || !Array.isArray(days) || !days.length || !days.every((day) => typeof day === "string" && settings.days.includes(day))) refuse(errors.schedule_incomplete);
  return { time: given, timezone, days: [...new Set(days as string[])] };
}

async function scheduleKind(call: Call, on: Target, personal: boolean): Promise<ScheduleType> {
  return (await refreshable(call, on, personal)) ? kinds.refreshable : kinds.not_refreshable;
}

export async function readRefreshSchedule(step: StepContext): Promise<Final> {
  const on = target(step);
  return withCall(step.environment, undefined, async (call) => {
    const personal = await isPersonal(call, on.workspace);
    const kind = await scheduleKind(call, on, personal);
    const operation = operationFor(rolesFor(kind).read, personal);
    const answer = await read(call, operation, slotValues(operation, on));
    if (!answer.ok) return fileFailure(step, on, places.schedule, answer);
    await fileItem(step, on, places.schedule, { answer: await body(answer) });
    return completed({ schedule: kind } satisfies ScheduleValues);
  });
}

function sent(schedule: Schedule, operation: ConfiguredOperation): JsonObject {
  const members = settings.members;
  const taken = Object.entries(members).filter(([slot]) => Object.hasOwn(operation.slots, slot)).map(([, member]) => member);
  const all = { [members.days]: [...schedule.days], [members.times]: [schedule.time], [members.enabled]: operationsConfig.schedule_body.enabled, [members.timezone]: schedule.timezone, [members.notify]: operationsConfig.schedule_body.notify };
  return Object.fromEntries(Object.entries(all).filter(([member]) => taken.includes(member)));
}

export async function configureSchedule(step: StepContext): Promise<Final> {
  const on = target(step);
  const schedule = scheduleOf(step.args);
  return withCall(step.environment, undefined, async (call) => {
    const personal = await isPersonal(call, on.workspace);
    const kind = await scheduleKind(call, on, personal);
    const roles = rolesFor(kind);
    const operation = operationFor(roles.write, personal);
    await step.record({ schedule_kind: kind, sent_schedule: sent(schedule, operation) } satisfies ScheduleHandle);
    const answer = await write(call, operation, slotValues(operation, { ...on, days: [...schedule.days], times: [schedule.time], enabled: operationsConfig.schedule_body.enabled, timezone: schedule.timezone, notify: operationsConfig.schedule_body.notify }));
    if (!answer.ok) return endOf(answer);
    const readBack = operationFor(roles.read, personal);
    const current = await read(call, readBack, slotValues(readBack, on));
    if (!current.ok) return fileFailure(step, on, places.schedule, current);
    await fileItem(step, on, places.schedule, { answer: await body(current) });
    return completed({ schedule: kind } satisfies ScheduleValues);
  });
}

function same(left: JsonValue | undefined, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

export async function settleSchedule(step: StepContext, ends: Ends): Promise<Final> {
  const on = target(step);
  const handle: ScheduleHandle = step.handle();
  const asked = handle.sent_schedule;
  const kind = typeof handle.schedule_kind === "string" ? handle.schedule_kind : undefined;
  const roles = kind === undefined ? undefined : scheduleRoles(kind);
  if (!isObject(asked) || kind === undefined || roles === undefined) return failed(ends.not_made);
  return withCall(step.environment, undefined, async (call) => {
    const current = await readFor(call, roles.read, on);
    if (!current.ok) return uncertain(ends.unknown);
    const value = await body(current);
    const members = settings.members;
    const compared = [members.days, members.times, members.enabled, members.timezone].filter((member) => Object.hasOwn(asked, member));
    if (!isObject(value) || !compared.every((member) => same(asked[member], value[member]))) return failed(ends.not_made);
    await fileItem(step, on, places.schedule, { answer: value });
    return completed({ schedule: kind } satisfies ScheduleValues);
  });
}
