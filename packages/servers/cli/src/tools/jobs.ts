import { isObject, readPath, type JsonObject, type JsonValue } from "@spotultra/server-core";
import { places } from "../layout/paths.js";
import { body, read, withCall, write, type Call } from "../operations/call.js";
import { operationsConfig } from "../operations/config.js";
import { operationFor, slotValues } from "../operations/table.js";
import { errors, refuse, stepError } from "../shared/errors.js";
import { completed, failed, uncertain, type Ends, type Final, type Resume, type StepContext } from "../work/steps.js";
import { target, type Target } from "./common.js";
import { fileItem } from "./file-answers.js";
import type { JobPolicy } from "../operations/job-policy.js";
import { workConfig } from "../work/config.js";
import { endOf } from "./ends.js";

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

interface Job {
  readonly on: Target;
  readonly jobType: string;
  readonly execution: JsonObject;
}

function jobOf(step: StepContext): Job {
  const on = target(step);
  const type = step.args[names.type];
  const { types, execution: words } = step.environment.jobPolicy;
  if (typeof type !== "string" || !Object.hasOwn(types, type)) refuse(errors.input_invalid, names.type);
  const given = step.args[names.parameters] ?? {};
  if (!isObject(given) || !Object.values(given).every((value) => typeof value === "string")) refuse(errors.input_invalid, names.parameters);
  const { job_type: jobType, parameter_type: parameterType } = types[type]!;
  const parameters = Object.fromEntries(Object.entries(given).map(([name, value]) => [name, parameterType === null ? value : { [words.value]: value, [words.type]: parameterType }]));
  return { on, jobType, execution: { [words.parameters]: parameters } };
}

function finalOf(policy: JobPolicy, instance: JsonObject, adopted: boolean): Final {
  const state = policy.classify(instance);
  if (state === "unknown" || state === "pending") return uncertain(stepError(errors.uncertain));
  const status = String(instance[policy.status]);
  const values: JsonObject = { status, job: instance[policy.id] ?? null, ...(adopted ? { adopted } : {}) } satisfies JobValues;
  if (state === "succeeded") return completed(values);
  const message = readPath(instance, policy.message);
  return failed(stepError(errors.job_failed, status, typeof message === "string" ? message : ""), values);
}

async function settled(step: StepContext, on: Target, instance: JsonObject, adopted = false): Promise<Final> {
  await fileItem(step, on, places.job, { answer: instance });
  return finalOf(step.environment.jobPolicy, instance, adopted);
}

async function awaitJob(step: StepContext, call: Call, on: Target, job: string, adopted = false): Promise<Final> {
  const operation = operationFor(call.operations.job_instance, false);
  for (;;) {
    const answer = await read(call, operation, slotValues(operation, { ...on, job }));
    if (!answer.ok) return endOf(answer);
    const instance = await body(call, answer);
    if (!isObject(instance)) return uncertain(stepError(errors.uncertain));
    if (step.environment.jobPolicy.classify(instance) !== "pending") return settled(step, on, instance, adopted);
    await call.sleep(call.polling.delay());
  }
}

async function instances(call: Call, on: Target, policy: JobPolicy): Promise<JsonObject[] | undefined> {
  const operation = operationFor(call.operations.job_instances, false);
  const answer = await read(call, operation, slotValues(operation, on));
  if (!answer.ok) return undefined;
  const value = await body(call, answer);
  const found = isObject(value) ? value[policy.collection] : undefined;
  return Array.isArray(found) && found.every(isObject) ? found : undefined;
}

export async function runItemJob(step: StepContext): Promise<Final> {
  const job = jobOf(step);
  const policy = step.environment.jobPolicy;
  const exclusive = step.args[names.exclusive];
  if (exclusive !== undefined && typeof exclusive !== "boolean") refuse(errors.input_invalid, names.exclusive);
  return withCall(step.environment, undefined, async (call) => {
    if (exclusive) {
      const listed = await instances(call, job.on, policy);
      if (!listed || listed.some(instance => policy.classify(instance) === "unknown")) return uncertain(stepError(errors.uncertain));
      const held = listed.filter(instance => policy.classify(instance) === "pending");
      if (held.length > 1) return uncertain(stepError(errors.uncertain));
      const adopted = held[0]?.[policy.id];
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
    if (!isObject(instance) || instance[policy.status] === undefined) return answer.ok ? uncertain(stepError(errors.uncertain)) : endOf(answer);
    await step.record({ job: instance[policy.id] ?? null } satisfies JobHandle);
    return settled(step, job.on, instance);
  });
}

export async function settleJob(step: StepContext, ends: Ends): Promise<Final | Resume> {
  const job = jobOf(step);
  const policy = step.environment.jobPolicy;
  const handle: JobHandle = step.handle();
  if (typeof handle.after !== "string") return failed(ends.not_made);
  const after = handle.after;
  return withCall(step.environment, undefined, async (call): Promise<Final | Resume> => {
    let id = typeof handle.job === "string" ? handle.job : undefined;
    if (id === undefined) {
      const listed = await instances(call, job.on, policy);
      const sent = Date.parse(after);
      if (!listed || !Number.isFinite(sent)) return uncertain(ends.unknown);
      const found = listed.filter((instance) => policy.startTime(instance[policy.start]) >= sent);
      const unclear = listed.filter((instance) => {
        const start = policy.startTime(instance[policy.start]);
        return Number.isNaN(start) || (start < sent && start >= sent - workConfig.job_start_tolerance_ms);
      });
      if (found.length !== 1 || unclear.length) return found.length || unclear.length ? uncertain(ends.unknown) : ends.unseen({});
      const candidate = found[0]![policy.id];
      if (typeof candidate !== "string" || !candidate) return uncertain(ends.unknown);
      id = candidate;
    }
    const known = id;
    const adopted = handle.adopted === true;
    return { resume: async (resumed) => withCall(resumed.environment, undefined, async (again) => awaitJob(resumed, again, job.on, known, adopted)) };
  });
}
