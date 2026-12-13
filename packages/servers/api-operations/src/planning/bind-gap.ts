import { ref, type StepContext } from "./step-context.js";
import { KEYS, interleave, type ValueMember } from "@spotultra/server-core";
import { states } from "./codes.js";
import { planningConfig } from "./config.js";
import { formInvalid } from "./request.js";
import type { PlanAnswers } from "./build-answers.js";
import type { PlanInputRegistry, PlanFeedback } from "./build-state.js";
import { baseInput } from "./input-facts.js";
import type { Known } from "./build-types.js";
import type { LookupBindings } from "./bind-lookup.js";

const { errors, texts, words } = planningConfig;
const reasons = errors.reasons;

interface GapBindingsContext {
  readonly registry: Pick<PlanInputRegistry, "record">;
  readonly answers: Pick<PlanAnswers, "answer">;
  readonly feedback: Pick<PlanFeedback, "block">;
  readonly unanswerable: Set<string>;
  readonly lookups: Pick<LookupBindings, "member">;
}

export class GapBindings {
  constructor(private readonly ports: GapBindingsContext) {}

  external(member: ValueMember): boolean {
    return (member[KEYS.gap] ?? "").startsWith(words.external_gap_prefix);
  }

  async gap(context: StepContext, member: ValueMember, required: boolean, known: Known): Promise<void> {
    const key = ref(context.key, member[KEYS.member]);
    if (this.external(member)) return this.ports.lookups.member(context, member, required, known, true);
    if (this.ports.answers.answer(key) !== undefined) formInvalid(key, reasons.not_answerable);
    this.ports.registry.record(baseInput(context, member, required, required ? states.blocked : states.left_out));
    this.ports.unanswerable.add(key);
    if (required) this.ports.feedback.block(key, member[KEYS.kind], interleave(texts.blocked_gap, [member[KEYS.gap] ?? ""]));
  }
}
