import { isObject, type JsonObject, type JsonValue } from "@spotultra/server-core";
import { places } from "../layout/paths.js";
import { body, list, read, withCall, write, type Call } from "../operations/call.js";
import { operationsConfig } from "../operations/config.js";
import { operationFor, slotValues } from "../operations/table.js";
import { errors, refuse, stepError } from "../shared/errors.js";
import { completed, failed, uncertain, type Ends, type Final, type Resume, type StepContext } from "../work/steps.js";
import { target, type Target } from "./common.js";
import { fileItem } from "./file-answers.js";
import { toolsConfig } from "./config.js";
import { endOf } from "./ends.js";

const settings = toolsConfig.jobs;
const names = operationsConfig.arguments;

interface JobHandle {
  readonly after?: JsonValue;
  readonly job?: JsonValue;
  readonly adopted?: boolean;
}

interface JobValues {
  readonly status: string;
  readonly job: JsonValue;
  readonly adopted?: boolean;
}

interface JobType {
  readonly job_type: string;
  readonly parameter_type?: string;
}

interface Job {
  readonly on: Target;
  readonly jobType: string;
  readonly execution: JsonObject;
}

function jobOf(step: StepContext): Job {
  const on = target(step);
  const type = step.args[names.type];
  const types: Readonly<Record<string, JobType>> = settings.job_types;
  if (typeof type !== "string" || !Object.hasOwn(types, type)) refuse(errors.input_invalid, names.type);
  const given = step.args[names.parameters] ?? {};
  if (!isObject(given) || !Object.values(given).every((value) => typeof value === "string")) refuse(errors.input_invalid, names.parameters);
  const words = settings.execution;
  const { job_type: jobType, parameter_type: parameterType } = types[type]!;
  const parameters = Object.fromEntries(Object.entries(given).map(([name, value]) => [name, parameterType === undefined ? value : { [words.value]: value, [words.type]: parameterType }]));
  return { on, jobType, execution: { [words.parameters]: parameters } };
}

function pending(instance: JsonObject): boolean {
  return settings.pending_statuses.includes(String(instance[settings.status_member]));
}

function finalOf(instance: JsonObject, adopted: boolean): Final {
  const status = String(instance[settings.status_member]);
  const values: JsonObject = { status, job: instance[settings.id_member] ?? null, ...(adopted ? { adopted } : {}) } satisfies JobValues;
  if (settings.completed_statuses.includes(status)) return completed(values);
  const reason = instance[settings.failure_member];
  const message = isObject(reason) ? reason[settings.failure_message_member] : undefined;
  return failed(stepError(errors.job_failed, status, typeof message === "string" ? message : ""), values);
}

async function settled(step: StepContext, on: Target, instance: JsonObject, adopted = false): Promise<Final> {
  await fileItem(step, on, places.job, { answer: instance });
  return finalOf(instance, adopted);
}

async function awaitJob(step: StepContext, call: Call, on: Target, job: string, adopted = false): Promise<Final> {
  const operation = operationFor(call.operations.job_instance, false);
  for (;;) {
    const answer = await read(call, operation, slotValues(operation, { ...on, job }));
    if (!answer.ok) return endOf(answer);
    const instance = await body(call, answer);
    if (!isObject(instance)) return uncertain(stepError(errors.uncertain));
    if (!pending(instance)) return settled(step, on, instance, adopted);
    await call.sleep(call.polling.delay());
  }
}

async function running(call: Call, on: Target): Promise<JsonObject[] | undefined> {
  const operation = operationFor(call.operations.job_instances, false);
  const answer = await read(call, operation, slotValues(operation, on));
  if (!answer.ok) return undefined;
  const value = await body(call, answer);
  const found = isObject(value) ? value[operationsConfig.collection_member] : undefined;
  return Array.isArray(found) ? found.filter(isObject).filter(pending) : undefined;
}

export async function runItemJob(step: StepContext): Promise<Final> {
  const job = jobOf(step);
  const exclusive = step.args[names.exclusive];
  if (exclusive !== undefined && typeof exclusive !== "boolean") refuse(errors.input_invalid, names.exclusive);
  return withCall(step.environment, undefined, async (call) => {
    if (exclusive) {
      const held = await running(call, job.on);
      if (held === undefined || held.length > 1) return uncertain(stepError(errors.uncertain));
      const adopted = held[0]?.[settings.id_member];
      if (held.length) {
        if (typeof adopted !== "string") return uncertain(stepError(errors.uncertain));
        await step.record({ after: new Date().toISOString(), job: adopted, adopted: true } satisfies JobHandle);
        return awaitJob(step, call, job.on, adopted, true);
      }
    }
    await step.record({ after: new Date().toISOString() } satisfies JobHandle);
    const operation = operationFor(call.operations.run_job, false);
    const answer = await write(call, operation, slotValues(operation, { ...job.on, job_type: job.jobType, execution: job.execution }));
    const instance = await body(call, answer);
    if (!isObject(instance) || instance[settings.status_member] === undefined) return answer.ok ? uncertain(stepError(errors.uncertain)) : endOf(answer);
    await step.record({ job: instance[settings.id_member] ?? null } satisfies JobHandle);
    return settled(step, job.on, instance);
  });
}

function startOf(instance: JsonObject): number {
  const start = instance[settings.start_member];
  return typeof start === "string" ? Date.parse(start + settings.utc_suffix) : Number.NaN;
}

export async function settleJob(step: StepContext, ends: Ends): Promise<Final | Resume> {
  const job = jobOf(step);
  const handle: JobHandle = step.handle();
  if (typeof handle.after !== "string") return failed(ends.not_made);
  const after = handle.after;
  return withCall(step.environment, undefined, async (call): Promise<Final | Resume> => {
    let id = typeof handle.job === "string" ? handle.job : undefined;
    if (id === undefined) {
      const operation = operationFor(call.operations.job_instances, false);
      const answer = await read(call, operation, slotValues(operation, job.on));
      if (!answer.ok) return uncertain(ends.unknown);
      const sent = Date.parse(after);
      const listed = (await list(call, answer)).filter(isObject);
      const found = listed.filter((instance) => startOf(instance) >= sent);
      const unclear = listed.filter((instance) => {
        const start = startOf(instance);
        return Number.isNaN(start) || (start < sent && start >= sent - settings.start_tolerance_ms);
      });
      if (found.length !== 1 || unclear.length) return found.length || unclear.length ? uncertain(ends.unknown) : ends.unseen({});
      id = String(found[0]![settings.id_member]);
    }
    const known = id;
    const adopted = handle.adopted === true;
    return { resume: async (resumed) => withCall(resumed.environment, undefined, async (again) => awaitJob(resumed, again, job.on, known, adopted)) };
  });
}
