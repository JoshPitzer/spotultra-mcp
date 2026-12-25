import { shared } from "../../shared/config.js";
import { requireSafeControlPath } from "../controls/paths.js";
import type { OperationMethod } from "../model/types.js";
import { CLOSED_KEYS, KEYS } from "../schema/vocabulary.js";
import { fail } from "../validation/errors.js";
import { isNonblankString, isPlainJsonObject, requireClosedKeys } from "../validation/json.js";
import type { ContractValidationContext } from "../validation/options.js";
import { lifecycleConfig } from "./config.js";

const roles = lifecycleConfig.grammar.job_roles;

function field(context: ContractValidationContext, value: unknown): string {
  const name = requireSafeControlPath(context, value);
  if (name.includes(shared.addresses.member_separator) || name.includes(shared.addresses.array_suffix)) fail();
  return name;
}

export type InputResolver = (address: string) => boolean;

function validateRun(context: ContractValidationContext, job: Record<string, unknown>, resolves: InputResolver): void {
  requireClosedKeys(job, CLOSED_KEYS.job_run);
  const { job_types, inputs, execution } = job;
  if (!isPlainJsonObject(job_types) || !isPlainJsonObject(inputs) || !isPlainJsonObject(execution)) fail();
  requireClosedKeys(inputs, CLOSED_KEYS.job_inputs);
  if (!Object.values(inputs).every((input) => typeof input === "string" && resolves(input))) fail();
  requireClosedKeys(execution, CLOSED_KEYS.job_execution);
  field(context, execution.parameters);
  if (field(context, execution.type) === field(context, execution.value)) fail();
  const entries = Object.entries(job_types);
  if (!entries.length || entries.length > context.limits.maxScalarSetItems) fail();
  const types = new Set<string>();
  for (const [item, mapping] of entries) {
    field(context, item);
    if (!isPlainJsonObject(mapping)) fail();
    requireClosedKeys(mapping, CLOSED_KEYS.job_type);
    const type = field(context, mapping.job_type);
    if (types.has(type)) fail();
    types.add(type);
    if (mapping.parameter_type !== null) field(context, mapping.parameter_type);
  }
}

export function validateJob(context: ContractValidationContext, document: Readonly<Record<string, unknown>>, method: OperationMethod, resolves: InputResolver): void {
  const job = document[KEYS.job];
  if (job === undefined) return;
  if (!isPlainJsonObject(job) || document[KEYS.refresh] !== undefined || document[KEYS.lifecycle_tracking] !== undefined) fail();
  if (job.role === roles.run) {
    if (method !== shared.http.methods.post) fail();
    validateRun(context, job, resolves);
    return;
  }
  if (method !== shared.http.methods.get) fail();
  if (job.role === roles.list) {
    requireClosedKeys(job, CLOSED_KEYS.job_list);
    field(context, job.start);
    if (!isNonblankString(job.unqualified_start_suffix)) fail();
  } else if (job.role === roles.detail) {
    requireClosedKeys(job, CLOSED_KEYS.job_detail);
    const id = field(context, job.id);
    const message = requireSafeControlPath(context, job.failure_message);
    if (message === id || message.includes(shared.addresses.array_suffix)) fail();
  } else fail();
}
