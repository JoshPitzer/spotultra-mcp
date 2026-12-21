import { checkStatedElements, checkValue } from "./input-forms.js";
import { ref, type StepContext } from "./step-context.js";
import { KEYS, type ValueMember } from "@spotultra/server-core";
import { bindings, states } from "./codes.js";
import { planningConfig } from "./config.js";
import { formInvalid } from "./request.js";
import type { PlanAnswers } from "./build-answers.js";
import type { PlanInputRegistry } from "./build-state.js";
import { baseInput } from "./input-facts.js";
import type { PersonBinding } from "./bind-person.js";

const { errors } = planningConfig;
const reasons = errors.reasons;
const answered = { answered: true } as const;

interface OptionBindingsContext {
  readonly registry: Pick<PlanInputRegistry, "record">;
  readonly answers: Pick<PlanAnswers, "answer">;
  readonly person: PersonBinding;
}

export class OptionBindings {
  constructor(private readonly ports: OptionBindingsContext) {}

  option(context: StepContext, member: ValueMember, required: boolean): void {
    const key = ref(context.key, member[KEYS.member]);
    const answer = this.ports.answers.answer(key);
    if (answer === undefined && required) { this.ports.person(context, member, required, false); return; }
    if (answer === undefined) { this.ports.registry.record(baseInput(context, member, required, states.left_out)); return; }
    if (answer.value === undefined) formInvalid(key, reasons.value_required);
    checkValue(context, member, key, answer.value);
    checkStatedElements(context, member, key, answer.value);
    this.ports.registry.record(baseInput(context, member, required, states.stated, { binding: { kind: bindings.value, value: answer.value }, ...answered }));
  }
}
