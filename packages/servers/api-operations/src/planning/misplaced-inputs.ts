import { isUnder, KEYS, misplacedInputs, type GivenValues } from "@spotultra/server-core";
import type { PlanFeedback, PlanInputRegistry } from "./build-state.js";
import { bindings, states } from "./codes.js";
import { formInvalid } from "./request.js";
import { ref, type StepContext } from "./step-context.js";

export async function checkMisplacedInputs(registry: Pick<PlanInputRegistry, "byRef" | "inputs">, feedback: Pick<PlanFeedback, "attempt" | "questions" | "refused" | "removeAt">, answered: readonly string[], { key, form, loaded: { document } }: StepContext): Promise<readonly string[]> {
  const misplaced = (values: GivenValues) => misplacedInputs(values, document[KEYS.members], form.run_parameters);
  const own = ref(key, "");
  const stated = [...answered, ...feedback.refused.flatMap(({ answer }) => answer.refs)].filter((entry) => entry.startsWith(own)).map((entry) => [entry.slice(own.length), []] as const);
  const bound = registry.inputs.flatMap(({ step, member, binding }) => step === key && binding !== undefined ? [[member, binding.kind === bindings.value ? [binding.value] : []] as const] : []);
  const given = new Map<string, readonly unknown[]>([...stated, ...bound]);
  for (let index = feedback.questions.length - 1; index >= 0; index -= 1) {
    const asked = registry.byRef.get(feedback.questions[index]!.ref);
    if (asked?.step === key && misplaced(new Map([...given, [asked.member, []]])).some(({ member }) => member === asked.member)) feedback.removeAt(index);
  }
  for (const { member, correction } of misplaced(given)) await feedback.attempt(() => formInvalid(ref(key, member), correction));
  const beside = registry.inputs.filter(({ step, state, member }) => step === key && state === states.left_out && misplaced(new Map([...given, [member, []]])).some((entry) => isUnder(member, entry.member)));
  return beside.map((input) => input.ref);
}
