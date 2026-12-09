import { answerToken } from "./identity-inputs.js";
import { ref, type StepContext } from "./step-context.js";
import { KEYS, interleave, type RuntimeSource, type ValueMember } from "@spotultra/server-core";
import { bindings, states } from "./codes.js";
import { planningConfig } from "./config.js";
import type { PlanAnswers } from "./build-answers.js";
import type { PlanGraph } from "./build-graph.js";
import type { PlanInputRegistry, PlanFeedback } from "./build-state.js";
import { baseInput } from "./input-facts.js";
import type { PlanInputRelations } from "./build-input-relations.js";
import type { PersonBinding } from "./bind-person.js";

const { runtime, texts } = planningConfig;
const answered = { answered: true } as const;

export interface RuntimeBindingsContext {
  readonly registry: Pick<PlanInputRegistry, "record">;
  readonly answers: Pick<PlanAnswers, "answer">;
  readonly graph: Pick<PlanGraph, "earlierProducer">;
  readonly relations: Pick<PlanInputRelations, "deferProducerContext">;
  readonly feedback: Pick<PlanFeedback, "block">;
  readonly unanswerable: Set<string>;
  readonly person: PersonBinding;
}

export class RuntimeBindings {
  constructor(private readonly ports: RuntimeBindingsContext) {}

  runtimeValue(context: StepContext, member: ValueMember, required: boolean): void {
    const source = member[KEYS.source] as RuntimeSource;
    const key = ref(context.key, member[KEYS.member]);
    const answer = this.ports.answers.answer(key);
    const chosen = runtime.client_chosen_handlers.includes(source[KEYS.handled_by]);
    if (chosen && answer !== undefined && answer.token === undefined) { this.ports.person(context, member, required, true); return; }
    if (answer !== undefined) {
      this.ports.registry.record(baseInput(context, member, required, states.stated, { binding: { kind: bindings.token, token: answerToken(key, answer) }, ...answered }));
      return;
    }
    const producedBy = source[KEYS.produced_by];
    const returns = source[KEYS.returns];
    if (producedBy !== undefined && returns !== undefined) {
      const producers = this.ports.graph.earlierProducer(context, [producedBy]);
      if (producers.length === 1) {
        this.ports.registry.record(baseInput(context, member, required, states.supplied_by_step, { binding: { kind: bindings.hand_over, step: producers[0]!, returns, ...(source[KEYS.state] === undefined ? {} : { state: source[KEYS.state] }) } }));
        const producerContext = source[KEYS.context];
        if (producerContext !== undefined) this.ports.relations.deferProducerContext({ consumer: context.key, producer: producers[0]!, context: producerContext });
        return;
      }
    }
    if (runtime.implemented_handlers.includes(source[KEYS.handled_by])) { this.ports.registry.record(baseInput(context, member, required, states.runtime, { binding: { kind: bindings.runtime, handled_by: source[KEYS.handled_by] } })); return; }
    if (chosen) { this.ports.person(context, member, required, true); return; }
    if (!required) { this.ports.registry.record(baseInput(context, member, required, states.left_out)); this.ports.unanswerable.add(key); return; }
    this.ports.registry.record(baseInput(context, member, required, states.blocked));
    this.ports.feedback.block(key, member[KEYS.kind], interleave(texts.blocked_runtime, [source[KEYS.handled_by]]));
  }
}
