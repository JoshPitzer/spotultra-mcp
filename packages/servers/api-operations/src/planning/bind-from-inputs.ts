import { ref, type StepContext } from "./step-context.js";
import { partRefs } from "./references.js";
import { KEYS, isUnder, type FromInputsSource, type ValueMember } from "@spotultra/server-core";
import { bindings, states } from "./codes.js";
import { planningConfig } from "./config.js";
import { formInvalid } from "./request.js";
import type { PlanAnswers } from "./build-answers.js";
import type { PlanInputRegistry } from "./build-state.js";
import { baseInput, rowOf } from "./input-facts.js";

const { errors } = planningConfig;

interface FromInputsBindingsContext {
  readonly registry: Pick<PlanInputRegistry, "inputs" | "record">;
  readonly answers: Pick<PlanAnswers, "answer">;
  readonly unanswerable: Set<string>;
}

export class FromInputsBindings {
  constructor(private readonly ports: FromInputsBindingsContext) {}

  joined(context: StepContext, member: ValueMember, required: boolean): void {
    const key = ref(context.key, member[KEYS.member]);
    if (this.ports.answers.answer(key) !== undefined) formInvalid(key, errors.reasons.not_answerable);
    const source = member[KEYS.source] as FromInputsSource;
    const row = rowOf(member[KEYS.member]);
    const filled = row === undefined || this.ports.registry.inputs.some((input) => input.step === context.key && input.member !== member[KEYS.member] && isUnder(input.member, row) && input.binding !== undefined && input.state !== states.left_out);
    if (!filled) { this.ports.registry.record(baseInput(context, member, required, states.left_out)); this.ports.unanswerable.add(key); return; }
    this.ports.registry.record(baseInput(context, member, required, states.fixed, { binding: { kind: bindings.joined, parts: partRefs(context.key, source[KEYS.parts]), separator: source[KEYS.separator] } }));
  }
}
