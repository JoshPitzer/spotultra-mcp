import { identityAnswer, identityQuestion, matchNames } from "./identity-inputs.js";
import { ref, type StepContext } from "./step-context.js";
import { KEYS, compareModes, interleave, isArrayMember, isGapResource, isIdentitySource, isLoaded, isUnder, shortMember, takesList, type IdentitySource, type ValueMember } from "@spotultra/server-core";
import { bindings, roles, states, valueKinds } from "./codes.js";
import { planningConfig } from "./config.js";
import type { PlanningCorpus, ProposedBinding } from "./types.js";
import type { PlanCatalog } from "./build-catalog.js";
import type { PlanForms } from "./build-forms.js";
import type { PlanAnswers } from "./build-answers.js";
import type { PlanConditions } from "./build-conditions.js";
import type { PlanGraph } from "./build-graph.js";
import type { PlanSets } from "./build-sets.js";
import type { PlanInputRegistry, PlanFeedback } from "./build-state.js";
import { baseInput } from "./build-facts.js";
import type { PlanInputRelations } from "./build-input-relations.js";
import type { PlannedSet } from "./build-types.js";

const { texts } = planningConfig;
const answered = { answered: true } as const;

export interface IdentityBindingsContext {
  readonly corpus: Pick<PlanningCorpus, "enumChoices" | "valueSource">;
  readonly registry: Pick<PlanInputRegistry, "record">;
  readonly graph: Pick<PlanGraph, "defer" | "earlierProducer" | "feedsContent" | "holder" | "steps" | "unfilter">;
  readonly sets: Pick<PlanSets, "registerIdentity" | "registerListInput" | "sameAsCandidates" | "select">;
  readonly catalog: Pick<PlanCatalog, "listOf">;
  readonly forms: Pick<PlanForms, "listConditions">;
  readonly answers: Pick<PlanAnswers, "answer" | "dormantChoices" | "given">;
  readonly feedback: Pick<PlanFeedback, "ask" | "block">;
  readonly compiler: Pick<PlanConditions, "conditions">;
  readonly relations: Pick<PlanInputRelations, "deferHandOverContext" | "deferSameAs">;
  readonly proposals: ProposedBinding[];
}

export class IdentityBindings {
  constructor(private readonly ports: IdentityBindingsContext) {}

  async identity(context: StepContext, member: ValueMember, required: boolean): Promise<void> {
    const source = member[KEYS.source] as IdentitySource;
    const key = ref(context.key, member[KEYS.member]);
    this.ports.sets.registerIdentity(key, source);
    if (member[KEYS.many] !== undefined) this.ports.sets.registerListInput(key);
    const answer = this.ports.answers.answer(key);
    if (answer === undefined) {
      const acceptsList = takesList(member);
      const usable = (source[KEYS.handed_over_by] ?? []).filter((entry) => (entry[KEYS.unbound] ?? []).length === 0 && (acceptsList || !isArrayMember(entry[KEYS.returns])));
      const unopened = !required && (context.loaded.document[KEYS.choices] ?? []).some((choice) => this.ports.answers.dormantChoices.has(ref(context.key, choice[KEYS.at])) && isUnder(member[KEYS.member], choice[KEYS.at]));
      const producers = this.ports.graph.feedsContent(context) || unopened ? [] : this.ports.graph.earlierProducer(context, usable.map((entry) => entry[KEYS.operation]));
      if (producers.length === 1) {
        const step = producers[0]!;
        const handOver = usable.find((entry) => entry[KEYS.operation] === this.ports.graph.steps.get(step)!.operation)!;
        this.ports.registry.record(baseInput(context, member, required, states.supplied_by_step, { binding: { kind: bindings.hand_over, step, returns: handOver[KEYS.returns], ...(handOver[KEYS.state] === undefined ? {} : { state: handOver[KEYS.state] }) } }));
        const handOverContext = handOver[KEYS.context];
        if (handOverContext !== undefined) this.ports.relations.deferHandOverContext({ consumer: context.key, producer: step, context: handOverContext });
        this.ports.proposals.push({ ref: key, step, returns: handOver[KEYS.returns], list: source[KEYS.collection], override: { match: matchNames(source), id: shortMember(source[KEYS.records], source[KEYS.identity]) } });
        return;
      }
      if (producers.length > 1) {
        this.ports.registry.record(baseInput(context, member, required, states.blocked));
        this.ports.feedback.block(key, member[KEYS.kind], interleave(texts.blocked_hand_over, [producers.join(texts.list_separator)]));
        return;
      }
      const holder = await this.ports.graph.holder(context, source);
      if (holder !== undefined) {
        this.ports.graph.defer({ ref: key, consumer: context.key, depth: context.depth, kind: member[KEYS.kind], source: holder.source, role: roles.selection, held: holder.step });
        this.ports.sets.select({ ref: key, step: context.key, fills: member[KEYS.many] !== undefined, source: holder.source, list: holder.list });
        this.ports.registry.record(baseInput(context, member, required, states.set, { binding: { kind: bindings.set, step: key, where: [] } }));
        this.ports.proposals.push({ ref: key, step: holder.step, returns: holder.source[KEYS.identity], list: source[KEYS.collection], override: { match: matchNames(source), id: shortMember(source[KEYS.records], source[KEYS.identity]) } });
        return;
      }
      const carried = await this.carriedParent(context, member, source);
      if (carried !== undefined) {
        this.ports.registry.record(baseInput(context, member, required, states.same_record, { binding: { kind: bindings.same_record, anchor: carried.anchor, record_member: carried.record_member } }));
        this.ports.graph.unfilter(carried.anchor, carried.input);
        return;
      }
      if (!required) { this.ports.registry.record(baseInput(context, member, required, states.left_out)); return; }
      this.ports.registry.record(baseInput(context, member, required, states.unresolved));
      const list = this.ports.catalog.listOf(source);
      const enumChoices = await Promise.all((source[KEYS.select_by] ?? []).map((entry) => this.ports.corpus.enumChoices(entry[KEYS.enum_ref])));
      const listed = list !== undefined ? await this.ports.forms.listConditions(source, list) : undefined;
      const candidates = this.ports.sets.sameAsCandidates(key, source);
      this.ports.feedback.ask(identityQuestion(context, member, source, { list, enumChoices, listed, candidates }));
      return;
    }
    const binding = identityAnswer(context, member, source, answer, (source) => this.ports.catalog.listOf(source));
    if (binding.kind === bindings.same_as) {
      this.ports.relations.deferSameAs({ ref: key, target: binding.ref });
      this.ports.registry.record(baseInput(context, member, required, states.same_as, { binding, ...answered }));
      return;
    }
    if (binding.kind === bindings.set) {
      const list = await this.ports.catalog.listOf(source);
      this.ports.graph.defer({ ref: key, consumer: context.key, depth: context.depth, kind: member[KEYS.kind], source, role: roles.selection });
      const where = binding.where === undefined ? [] : await this.ports.compiler.conditions(key, list?.[KEYS.conditions] ?? [], list, binding.where, context.depth, false);
      const chosen: PlannedSet = { ref: key, step: context.key, fills: member[KEYS.many] !== undefined, source, ...(list === undefined ? {} : { list }) };
      this.ports.sets.select(chosen);
      this.ports.registry.record(baseInput(context, member, required, states.set, { binding: { kind: bindings.set, step: key, where }, ...answered }));
      return;
    }
    this.ports.registry.record(baseInput(context, member, required, binding.kind === bindings.each ? states.each : states.stated, { binding, ...answered }));
    if (binding.kind === bindings.each || binding.token === undefined) this.ports.graph.defer({ ref: key, consumer: context.key, depth: context.depth, kind: member[KEYS.kind], source, role: roles.lookup });
  }

  private async carriedParent(context: StepContext, member: ValueMember, source: IdentitySource): Promise<{ readonly anchor: string; readonly input: string; readonly record_member: string } | undefined> {
    for (const other of context.loaded.document[KEYS.members]) {
      const carrier = other[KEYS.source];
      if (other === member || other[KEYS.kind] !== valueKinds.identity || !isIdentitySource(carrier) || other[KEYS.many] !== undefined) continue;
      const anchor = ref(context.key, other[KEYS.member]);
      if (!Object.hasOwn(this.ports.answers.given, anchor)) continue;
      const given = this.ports.answers.given[anchor]!;
      if (given.set === undefined && given.match === undefined && given.id === undefined && given.token === undefined) continue;
      const binding = (carrier[KEYS.context] ?? []).find((entry) => entry[KEYS.from] === member[KEYS.member]);
      if (binding === undefined) continue;
      const supplier = this.ports.corpus.valueSource(carrier[KEYS.operation]);
      if (!isLoaded(supplier)) continue;
      if (supplier.document[KEYS.members].find((entry) => entry[KEYS.member] === binding[KEYS.input])?.[KEYS.required] !== false) continue;
      const list = supplier.document[KEYS.lists]?.find((entry) => entry[KEYS.records] === carrier[KEYS.records]);
      const condition = list?.[KEYS.conditions].find((entry) => {
        const resource = entry[KEYS.resource];
        return entry[KEYS.compare] === compareModes.identity && entry[KEYS.filter]?.[KEYS.input] === binding[KEYS.input]
          && resource !== undefined && !isGapResource(resource) && resource[KEYS.operation] === source[KEYS.operation] && resource[KEYS.records] === source[KEYS.records];
      });
      if (condition !== undefined) return { anchor, input: binding[KEYS.input], record_member: condition[KEYS.member] };
    }
    return undefined;
  }
}
