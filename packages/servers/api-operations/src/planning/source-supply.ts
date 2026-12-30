import { sourceKey } from "./references.js";
import { ref, type StepContext } from "./step-context.js";
import { KEYS, isArrayMember, isUnder, ARRAY_MEMBER_PREFIX, type IdentitySource, type JsonValue, type ValueMember } from "@spotultra/server-core";
import { bindings, effects, roles, states } from "./codes.js";
import type { ProposedBinding, ReturnedField } from "./types.js";
import type { PlanCatalog } from "./build-catalog.js";
import type { PlanAnswers } from "./build-answers.js";
import type { PlanConditions } from "./build-conditions.js";
import type { PlanGraph } from "./build-graph.js";
import type { PlanSets } from "./build-sets.js";
import type { PlanInputRegistry } from "./build-state.js";
import { baseInput, shortReturned, suppliedInput } from "./input-facts.js";
import { recordMembersFor } from "./identity-inputs.js";
import type { PlanInputRelations } from "./build-input-relations.js";

type HandOver = NonNullable<IdentitySource["handed_over_by"]>[number];

interface Producing {
  readonly usable: readonly HandOver[];
  readonly producers: readonly string[];
}

interface SourceSupplyContext {
  readonly registry: Pick<PlanInputRegistry, "byRef" | "inputs" | "record">;
  readonly graph: Pick<PlanGraph, "defer" | "earlierProducer" | "earlierSteps" | "feedsContent" | "holder" | "holds" | "steps">;
  readonly sets: Pick<PlanSets, "identitySources" | "select">;
  readonly catalog: Pick<PlanCatalog, "listOf" | "listsOf">;
  readonly answers: Pick<PlanAnswers, "dormant">;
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

  handOver(context: StepContext, member: ValueMember, required: boolean, step: string, handOver: HandOver): void {
    this.ports.registry.record(suppliedInput(context, member, required, step, handOver[KEYS.returns], handOver[KEYS.state]));
    const handOverContext = handOver[KEYS.context];
    if (handOverContext !== undefined) this.ports.relations.deferHandOverContext({ consumer: context.key, producer: step, context: handOverContext });
  }

  listedBefore(key: string): readonly ReturnedField[] {
    const input = this.ports.registry.byRef.get(key);
    const source = this.ports.sets.identitySources.get(key);
    if (input === undefined || source === undefined) return [];
    return this.ports.graph.earlierSteps(input.step).filter((step) => !this.askedFor(step, source)).flatMap((step) => {
      const { operation, effect } = this.ports.graph.steps.get(step)!;
      return effect !== effects.read ? [] : this.ports.catalog.listsOf(operation).flatMap((list) => recordMembersFor({ operation, records: list[KEYS.records] }, list, source).map((member) => ({ step, member: shortReturned(member) })));
    });
  }

  private askedFor(step: string, source: IdentitySource): boolean {
    return this.ports.registry.inputs.some((input) => {
      const own = input.step === step && input.required ? this.ports.sets.identitySources.get(input.ref) : undefined;
      return own !== undefined && sourceKey(own) === sourceKey(source);
    });
  }

  offered(key: string): boolean {
    return this.ports.offers.has(key);
  }

  returnedBy(source: IdentitySource, { step, member }: ReturnedField): HandOver | undefined {
    return (source[KEYS.handed_over_by] ?? []).find((entry) => entry[KEYS.operation] === this.ports.graph.steps.get(step)?.operation && [entry[KEYS.returns], shortReturned(entry[KEYS.returns])].includes(member) && (entry[KEYS.unbound] ?? []).length === 0);
  }

  async supplied(context: StepContext, member: ValueMember, required: boolean, source: IdentitySource, acceptsList: boolean, fills: boolean): Promise<boolean> {
    const key = ref(context.key, member[KEYS.member]);
    const { usable, producers } = this.producing(context, member, required, source, acceptsList);
    if (producers.length > 1 || !required && producers.length) {
      if (required || !member[KEYS.member].includes(ARRAY_MEMBER_PREFIX)) this.ports.offers.set(key, producers.map((step) => ({ step, member: shortReturned(usable.find((entry) => entry[KEYS.operation] === this.ports.graph.steps.get(step)!.operation)![KEYS.returns]) })));
      if (required) return false;
    } else if (producers.length === 1) {
      const step = producers[0]!;
      const handOver = usable.find((entry) => entry[KEYS.operation] === this.ports.graph.steps.get(step)!.operation)!;
      this.handOver(context, member, required, step, handOver);
      this.ports.proposals.push({ ref: key, step });
      return true;
    }
    const holder = await this.ports.graph.holder(context, source);
    if (holder === undefined) return false;
    this.ports.graph.defer({ ref: key, consumer: context.key, depth: context.depth, source: holder.source, role: roles.selection, held: holder.step });
    this.ports.sets.select({ ref: key, step: context.key, fills, source: holder.source, list: holder.list });
    this.ports.registry.record(baseInput(context, member, required, states.set, { binding: { kind: bindings.set, step: key, where: [] } }));
    this.ports.proposals.push({ ref: key, step: holder.step });
    return true;
  }

  async selectSet(context: StepContext, member: ValueMember, required: boolean, source: IdentitySource, where: Readonly<Record<string, JsonValue>> | undefined, fills: boolean): Promise<void> {
    const key = ref(context.key, member[KEYS.member]);
    const list = this.ports.catalog.listOf(source);
    this.ports.graph.defer({ ref: key, consumer: context.key, depth: context.depth, source, role: roles.selection });
    const conditions = where === undefined ? [] : await this.ports.compiler.conditions(key, list?.[KEYS.conditions] ?? [], list, where, context.depth, false);
    this.ports.sets.select({ ref: key, step: context.key, fills, source, ...(list === undefined ? {} : { list }) });
    this.ports.registry.record(baseInput(context, member, required, states.set, { binding: { kind: bindings.set, step: key, where: conditions } }));
  }
}
