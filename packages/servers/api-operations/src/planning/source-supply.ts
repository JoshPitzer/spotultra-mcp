import { matchNames } from "./identity-inputs.js";
import { ref, type StepContext } from "./step-context.js";
import { KEYS, addressParts, interleave, isArrayMember, isUnder, shortMember, type IdentitySource, type JsonValue, type ValueMember } from "@spotultra/server-core";
import { bindings, roles, states, valueKinds } from "./codes.js";
import { planningConfig } from "./config.js";
import type { PlanInput, ProposedBinding, ReturnedField } from "./types.js";
import type { PlanCatalog } from "./build-catalog.js";
import type { PlanAnswers } from "./build-answers.js";
import type { PlanConditions } from "./build-conditions.js";
import type { PlanGraph } from "./build-graph.js";
import type { PlanSets } from "./build-sets.js";
import type { PlanInputRegistry, PlanFeedback } from "./build-state.js";
import { baseInput } from "./input-facts.js";
import type { PlanInputRelations } from "./build-input-relations.js";

const { texts } = planningConfig;
const answered = { answered: true } as const;

type HandOver = NonNullable<IdentitySource["handed_over_by"]>[number];

function shortReturned(handOver: HandOver): string {
  return addressParts(handOver[KEYS.returns]).path;
}

interface Producing {
  readonly usable: readonly HandOver[];
  readonly producers: readonly string[];
}

interface SourceSupplyContext {
  readonly registry: Pick<PlanInputRegistry, "record">;
  readonly graph: Pick<PlanGraph, "defer" | "earlierProducer" | "feedsContent" | "holder" | "holds" | "steps">;
  readonly sets: Pick<PlanSets, "select">;
  readonly catalog: Pick<PlanCatalog, "listOf">;
  readonly answers: Pick<PlanAnswers, "dormant">;
  readonly feedback: Pick<PlanFeedback, "block">;
  readonly compiler: Pick<PlanConditions, "conditions">;
  readonly relations: Pick<PlanInputRelations, "deferHandOverContext">;
  readonly proposals: ProposedBinding[];
  readonly offers: Map<string, readonly ReturnedField[]>;
}

export class SourceSupply {
  constructor(private readonly ports: SourceSupplyContext) {}

  private producing(context: StepContext, member: ValueMember, required: boolean, source: IdentitySource, acceptsList: boolean): Producing {
    const usable = (source[KEYS.handed_over_by] ?? []).filter((entry) => (entry[KEYS.unbound] ?? []).length === 0 && (acceptsList || !isArrayMember(entry[KEYS.returns])));
    const unopened = !required && (context.loaded.document[KEYS.choices] ?? []).some((choice) => this.ports.answers.dormant(context.key, choice[KEYS.at]) && isUnder(member[KEYS.member], choice[KEYS.at]));
    const producers = this.ports.graph.feedsContent(context) || unopened ? [] : this.ports.graph.earlierProducer(context, usable.map((entry) => entry[KEYS.operation]));
    return { usable, producers };
  }

  suppliable(context: StepContext, member: ValueMember, required: boolean, source: IdentitySource, acceptsList: boolean): boolean {
    return required && this.producing(context, member, required, source, acceptsList).producers.length > 0 || this.ports.graph.holds(context, source);
  }

  handOver(context: StepContext, member: ValueMember, required: boolean, step: string, handOver: HandOver, stated: Partial<PlanInput> = {}): void {
    this.ports.registry.record(baseInput(context, member, required, states.supplied_by_step, { binding: { kind: bindings.hand_over, step, returns: handOver[KEYS.returns], ...(handOver[KEYS.state] === undefined ? {} : { state: handOver[KEYS.state] }) }, ...stated }));
    const handOverContext = handOver[KEYS.context];
    if (handOverContext !== undefined) this.ports.relations.deferHandOverContext({ consumer: context.key, producer: step, context: handOverContext });
  }

  returnedBy(source: IdentitySource, { step, member }: ReturnedField): HandOver | undefined {
    return (source[KEYS.handed_over_by] ?? []).find((entry) => entry[KEYS.operation] === this.ports.graph.steps.get(step)?.operation && [entry[KEYS.returns], shortReturned(entry)].includes(member) && (entry[KEYS.unbound] ?? []).length === 0);
  }

  async supplied(context: StepContext, member: ValueMember, required: boolean, source: IdentitySource, acceptsList: boolean, fills: boolean): Promise<boolean> {
    const key = ref(context.key, member[KEYS.member]);
    const { usable, producers } = this.producing(context, member, required, source, acceptsList);
    const override = { match: matchNames(source), ...(member[KEYS.kind] === valueKinds.identity ? { id: shortMember(source[KEYS.records], source[KEYS.identity]) } : {}) };
    if (!required && producers.length) {
      if (!member[KEYS.member].includes(planningConfig.refs.element_list_marker)) this.ports.offers.set(key, producers.map((step) => ({ step, member: shortReturned(usable.find((entry) => entry[KEYS.operation] === this.ports.graph.steps.get(step)!.operation)!) })));
    } else if (producers.length === 1) {
      const step = producers[0]!;
      const handOver = usable.find((entry) => entry[KEYS.operation] === this.ports.graph.steps.get(step)!.operation)!;
      this.handOver(context, member, required, step, handOver);
      this.ports.proposals.push({ ref: key, step, returns: handOver[KEYS.returns], list: source[KEYS.collection], override });
      return true;
    } else if (producers.length > 1) {
      this.ports.registry.record(baseInput(context, member, required, states.blocked));
      this.ports.feedback.block(key, member[KEYS.kind], interleave(texts.blocked_hand_over, [producers.join(texts.list_separator)]));
      return true;
    }
    const holder = await this.ports.graph.holder(context, source);
    if (holder === undefined) return false;
    this.ports.graph.defer({ ref: key, consumer: context.key, depth: context.depth, kind: member[KEYS.kind], source: holder.source, role: roles.selection, held: holder.step });
    this.ports.sets.select({ ref: key, step: context.key, fills, source: holder.source, list: holder.list });
    this.ports.registry.record(baseInput(context, member, required, states.set, { binding: { kind: bindings.set, step: key, where: [] } }));
    this.ports.proposals.push({ ref: key, step: holder.step, returns: holder.source[KEYS.identity], list: source[KEYS.collection], override });
    return true;
  }

  async selectSet(context: StepContext, member: ValueMember, required: boolean, source: IdentitySource, where: Readonly<Record<string, JsonValue>> | undefined, fills: boolean): Promise<void> {
    const key = ref(context.key, member[KEYS.member]);
    const list = this.ports.catalog.listOf(source);
    this.ports.graph.defer({ ref: key, consumer: context.key, depth: context.depth, kind: member[KEYS.kind], source, role: roles.selection });
    const conditions = where === undefined ? [] : await this.ports.compiler.conditions(key, list?.[KEYS.conditions] ?? [], list, where, context.depth, false);
    this.ports.sets.select({ ref: key, step: context.key, fills, source, ...(list === undefined ? {} : { list }) });
    this.ports.registry.record(baseInput(context, member, required, states.set, { binding: { kind: bindings.set, step: key, where: conditions }, ...answered }));
  }
}
