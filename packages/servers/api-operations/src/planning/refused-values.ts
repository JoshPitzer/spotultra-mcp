import { interleave, memberRefusals } from "@spotultra/server-core";
import type { PlanFeedback, PlanInputRegistry } from "./build-state.js";
import { bindings } from "./codes.js";
import { planningConfig } from "./config.js";
import { leaves } from "./input-facts.js";
import { formInvalid } from "./request.js";
import type { StepContext } from "./step-context.js";

const { reasons } = planningConfig.errors;

export async function checkRefusedValues(registry: Pick<PlanInputRegistry, "inputs">, feedback: Pick<PlanFeedback, "attempt">, { key, loaded: { document } }: StepContext): Promise<void> {
  for (const { ref, step, member, binding } of [...registry.inputs]) {
    if (step !== key || binding?.kind !== bindings.value) continue;
    const given = leaves(binding.value);
    const refused = memberRefusals(document, member).find(({ value }) => given.includes(value));
    if (refused !== undefined) await feedback.attempt(() => formInvalid(ref, interleave(reasons.value_refused, [JSON.stringify(refused.value), refused.correction])));
  }
}
