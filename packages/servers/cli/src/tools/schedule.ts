import { isObject, pattern, type JsonObject, type JsonValue } from "@spotultra/server-core";
import { body, read, withCall, write } from "../operations/call.js";
import { operationsConfig } from "../operations/config.js";
import { operationFor, operations, slotValues } from "../operations/table.js";
import { errors, refuse, stepError } from "../shared/errors.js";
import { completed, failed, uncertain, type Final, type StepContext } from "../work/steps.js";
import { fileFailure, fileItem, isPersonal, readFor, target } from "./common.js";
import { toolsConfig } from "./config.js";
import { endOf } from "./ends.js";
import { places } from "../layout/paths.js";

const settings = toolsConfig.schedule;
const names = operationsConfig.arguments;
const time = pattern(settings.time);

interface Schedule {
  readonly time: string;
  readonly timezone: string;
  readonly days: readonly string[];
}

export function scheduleOf(args: JsonObject): Schedule {
  const given = args[names.time] ?? settings.default_time;
  if (typeof given !== "string" || !time.test(given)) refuse(errors.schedule_time_invalid);
  const timezone = args[names.timezone];
  const days = args[names.days] ?? settings.default_days;
  if (typeof timezone !== "string" || !timezone.trim() || !Array.isArray(days) || !days.length || !days.every((day) => typeof day === "string" && settings.days.includes(day))) refuse(errors.schedule_incomplete);
  return { time: given, timezone, days: [...new Set(days as string[])] };
}

function sent(schedule: Schedule): JsonObject {
  const members = settings.members;
  return { [members.days]: [...schedule.days], [members.times]: [schedule.time], [members.enabled]: operationsConfig.schedule_body.enabled, [members.timezone]: schedule.timezone, [members.notify]: operationsConfig.schedule_body.notify };
}

export async function configureSchedule(step: StepContext): Promise<Final> {
  const on = target(step);
  const schedule = scheduleOf(step.args);
  return withCall(step.environment, undefined, async (call) => {
    const personal = await isPersonal(call, on.workspace);
    await step.record({ schedule: sent(schedule) });
    const operation = operationFor(operations.set_schedule, personal);
    const answer = await write(call, operation, slotValues(operation, { ...on, days: [...schedule.days], times: [schedule.time], enabled: operationsConfig.schedule_body.enabled, timezone: schedule.timezone, notify: operationsConfig.schedule_body.notify }));
    if (!answer.ok) return endOf(answer);
    const readBack = operationFor(operations.read_schedule, personal);
    const current = await read(call, readBack, slotValues(readBack, on));
    if (!current.ok) return fileFailure(step, on, places.schedule, current);
    await fileItem(step, on, places.schedule, { answer: await body(current) });
    return completed();
  });
}

function same(left: JsonValue | undefined, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

export async function settleSchedule(step: StepContext): Promise<Final> {
  const on = target(step);
  const asked = step.handle().schedule;
  if (!isObject(asked)) return failed(stepError(errors.change_not_made));
  return withCall(step.environment, undefined, async (call) => {
    const current = await readFor(call, operations.read_schedule, on);
    if (!current.ok) return uncertain(stepError(errors.work_interrupted));
    const value = await body(current);
    const members = settings.members;
    const compared = [members.days, members.times, members.enabled, members.timezone];
    if (!isObject(value) || !compared.every((member) => same(asked[member], value[member]))) return failed(stepError(errors.change_not_made));
    await fileItem(step, on, places.schedule, { answer: value });
    return completed();
  });
}
