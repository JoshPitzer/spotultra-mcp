import type { JsonObject } from "../../shared/json.js";
import { KEYS } from "../schema/vocabulary.js";
import { lifecycleConfig } from "./config.js";

const { grammar: { job_roles: roles }, run_parameters: shown } = lifecycleConfig;

interface JobRun {
  readonly role: string;
  readonly job_types: Readonly<Record<string, { readonly job_type: string; readonly parameter_type: string | null; readonly parameter_name?: string }>>;
  readonly inputs: { readonly job_type: string; readonly execution: string; readonly parameters?: string };
  readonly execution: { readonly parameters: string; readonly value: string; readonly type: string };
}

export interface RunParameters {
  readonly inputs: JobRun["inputs"];
  readonly forms: Readonly<Record<string, JsonObject>>;
}

export function runParameters(document: Readonly<Record<string, unknown>>): RunParameters | undefined {
  const job = document[KEYS.job] as JobRun | undefined;
  if (job?.role !== roles.run && job?.role !== roles.schedule) return undefined;
  const { parameters, value, type } = job.execution;
  const forms = Object.values(job.job_types).map(({ job_type: jobType, parameter_type: parameterType, parameter_name: parameterName }) => {
    if (parameterName !== undefined) return [jobType, { [parameters]: [{ [parameterName]: shown.name, ...(parameterType === null ? {} : { [type]: parameterType }), [value]: shown.value }] }] as const;
    const given = parameterType === null ? shown.value : { [value]: shown.value, [type]: parameterType };
    return [jobType, { [parameters]: { [shown.name]: given } }] as const;
  });
  return { inputs: job.inputs, forms: Object.fromEntries(forms) };
}
