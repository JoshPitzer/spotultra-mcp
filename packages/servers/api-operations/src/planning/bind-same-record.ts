import { ref, type StepContext } from "./step-context.js";
import { KEYS, type SameRecordSource, type ValueMember } from "@spotultra/server-core";
import { bindings, states } from "./codes.js";
import { planningConfig } from "./config.js";
import { formInvalid } from "./request.js";
import type { PlanAnswers } from "./build-answers.js";
import type { PlanInputRegistry } from "./build-state.js";
import { baseInput } from "./input-facts.js";

const { errors } = planningConfig;
const reasons = errors.reasons;

export interface SameRecordBindingsContext {
  readonly registry: Pick<PlanInputRegistry, "byRef" | "record">;
  readonly answers: Pick<PlanAnswers, "answer">;
  readonly unanswerable: Set<string>;
}

export class SameRecordBindings {
  constructor(private readonly ports: SameRecordBindingsContext) {}

  sameRecord(context: StepContext, member: ValueMember, required: boolean): void {
    const source = member[KEYS.source] as SameRecordSource;
    const key = ref(context.key, member[KEYS.member]);
    if (this.ports.answers.answer(key) !== undefined) formInvalid(key, reasons.not_answerable);
    const anchor = this.ports.registry.byRef.get(ref(context.key, source[KEYS.input]));
    const absent = anchor === undefined || anchor.state === states.left_out || anchor.state === states.not_chosen;
    if (absent) {
      const rule = source[KEYS.when_anchor_absent];
      if (typeof rule === "object") { this.ports.registry.record(baseInput(context, member, required, states.fixed, { binding: { kind: bindings.value, value: rule[KEYS.value] } })); return; }
      this.ports.registry.record(baseInput(context, member, required, states.left_out));
      this.ports.unanswerable.add(key);
      return;
    }
    const allowed = source[KEYS.allowed];
    this.ports.registry.record(baseInput(context, member, required, states.same_record, { binding: { kind: bindings.same_record, anchor: anchor.ref, record_member: source[KEYS.record_member], ...(allowed === undefined ? {} : { allowed: allowed[KEYS.enum_ref] }) } }));
  }
}
