import { requestMember, type JsonObject } from "@spotultra/server-core";
import type { PlanInputRegistry } from "./build-state.js";
import { bindings, states } from "./codes.js";
import { ref, type StepContext } from "./step-context.js";

const open: readonly string[] = [states.left_out, states.unresolved];

export function runParameterForms(registry: Pick<PlanInputRegistry, "byRef">, contexts: readonly StepContext[]): Readonly<Record<string, JsonObject>> {
  return Object.fromEntries(contexts.flatMap(({ key, form: { run_parameters: run } }) => {
    if (run === undefined) return [];
    const execution = ref(key, requestMember(run.inputs.execution));
    if (!open.includes(registry.byRef.get(execution)?.state ?? "")) return [];
    const jobType = registry.byRef.get(ref(key, requestMember(run.inputs.job_type)))?.binding;
    const shown = Object.entries(run.forms).filter(([value]) => jobType === undefined || jobType.kind === bindings.value && jobType.value === value);
    return shown.length ? [[execution, Object.fromEntries(shown)] as const] : [];
  }));
}
