import { answerToken } from "./identity-inputs.js";
import { inputLabel, inputReason } from "./input-forms.js";
import { ref, type StepContext } from "./step-context.js";
import { KEYS, interleave, type RuntimeSource, type ValueMember } from "@spotultra/server-core";
import { bindings, states, valueKinds } from "./codes.js";
import { planningConfig } from "./config.js";
import type { PlanAnswers } from "./build-answers.js";
import type { PlanGraph } from "./build-graph.js";
import type { PlanInputRegistry, PlanFeedback } from "./build-state.js";
import { baseInput, shortReturned } from "./input-facts.js";
import type { PlanInputRelations } from "./build-input-relations.js";
import type { PersonBinding } from "./bind-person.js";
import type { ReturnedField } from "./types.js";

const { runtime, texts } = planningConfig;

interface RuntimeBindingsContext {
  readonly registry: Pick<PlanInputRegistry, "record">;
  readonly answers: Pick<PlanAnswers, "answer">;
  readonly graph: Pick<PlanGraph, "earlierProducer" | "steps">;
  readonly relations: Pick<PlanInputRelations, "deferProducerContext">;
  readonly feedback: Pick<PlanFeedback, "ask" | "block">;
  readonly offers: Map<string, readonly ReturnedField[]>;
  readonly unanswerable: Set<string>;
  readonly person: PersonBinding;
}

export class RuntimeBindings {
  constructor(private readonly ports: RuntimeBindingsContext) {}

  returnedBy(source: RuntimeSource, { step, member }: ReturnedField): string | undefined {
    const returns = source[KEYS.returns];
    return returns !== undefined && source[KEYS.produced_by] === this.ports.graph.steps.get(step)?.operation && [returns, shortReturned(returns)].includes(member) ? returns : undefined;
  }

  handOver(context: StepContext, member: ValueMember, required: boolean, step: string, returns: string): void {
    const source = member[KEYS.source] as RuntimeSource;
    this.ports.registry.record(baseInput(context, member, required, states.supplied_by_step, { binding: { kind: bindings.hand_over, step, returns, ...(source[KEYS.state] === undefined ? {} : { state: source[KEYS.state] }) } }));
    const producerContext = source[KEYS.context];
    if (producerContext !== undefined) this.ports.relations.deferProducerContext({ consumer: context.key, producer: step, context: producerContext });
  }

  runtimeValue(context: StepContext, member: ValueMember, required: boolean): void {
    const source = member[KEYS.source] as RuntimeSource;
    const key = ref(context.key, member[KEYS.member]);
    const answer = this.ports.answers.answer(key);
    const chosen = runtime.client_chosen_handlers.includes(source[KEYS.handled_by]);
    if (chosen && answer !== undefined && answer.token === undefined) { this.ports.person(context, member, required, true); return; }
    if (answer !== undefined) {
      this.ports.registry.record(baseInput(context, member, required, states.stated, { binding: { kind: bindings.token, token: answerToken(key, answer) } }));
      return;
    }
    const producedBy = source[KEYS.produced_by];
    const returns = source[KEYS.returns];
    const producers = producedBy === undefined ? [] : this.ports.graph.earlierProducer(context, [producedBy]);
    if (returns !== undefined && producers.length === 1) { this.handOver(context, member, required, producers[0]!, returns); return; }
    if (runtime.implemented_handlers.includes(source[KEYS.handled_by])) { this.ports.registry.record(baseInput(context, member, required, states.runtime, { binding: { kind: bindings.runtime } })); return; }
    if (chosen) { this.ports.person(context, member, required, true); return; }
    if (!required) { this.ports.registry.record(baseInput(context, member, required, states.left_out)); this.ports.unanswerable.add(key); return; }
    if (returns !== undefined && producers.length > 1) {
      this.ports.offers.set(key, producers.map((step) => ({ step, member: shortReturned(returns) })));
      this.ports.registry.record(baseInput(context, member, required, states.unresolved));
      this.ports.feedback.ask({ ref: key, kind: valueKinds.runtime, ask: inputLabel(context, member[KEYS.member]), why: inputReason(context), answer_forms: {} });
      return;
    }
    this.ports.registry.record(baseInput(context, member, required, states.blocked));
    this.ports.feedback.block(key, interleave(texts.blocked_runtime, [source[KEYS.handled_by]]));
  }
}
