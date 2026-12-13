import { identityAnswer, identityQuestion } from "./identity-inputs.js";
import { ref, type StepContext } from "./step-context.js";
import { KEYS, compareModes, isGapResource, isIdentitySource, isLoaded, takesList, type IdentitySource, type ValueMember } from "@spotultra/server-core";
import { bindings, roles, states, valueKinds } from "./codes.js";
import type { PlanningCorpus } from "./types.js";
import type { PlanCatalog } from "./build-catalog.js";
import type { PlanForms } from "./build-forms.js";
import type { PlanAnswers } from "./build-answers.js";
import type { PlanGraph } from "./build-graph.js";
import type { PlanSets } from "./build-sets.js";
import type { PlanInputRegistry, PlanFeedback } from "./build-state.js";
import { baseInput } from "./input-facts.js";
import type { PlanInputRelations } from "./build-input-relations.js";
import type { SourceSupply } from "./source-supply.js";

const answered = { answered: true } as const;

interface IdentityBindingsContext {
  readonly corpus: Pick<PlanningCorpus, "enumChoices" | "valueSource">;
  readonly registry: Pick<PlanInputRegistry, "record">;
  readonly graph: Pick<PlanGraph, "defer" | "unfilter">;
  readonly sets: Pick<PlanSets, "registerIdentity" | "registerListInput" | "sameAsCandidates">;
  readonly catalog: Pick<PlanCatalog, "listOf">;
  readonly forms: Pick<PlanForms, "listConditions">;
  readonly answers: Pick<PlanAnswers, "answer" | "given">;
  readonly feedback: Pick<PlanFeedback, "ask">;
  readonly relations: Pick<PlanInputRelations, "deferSameAs">;
  readonly supply: Pick<SourceSupply, "selectSet" | "supplied">;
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
      if (await this.ports.supply.supplied(context, member, required, source, takesList(member), member[KEYS.many] !== undefined)) return;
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
      await this.ports.supply.selectSet(context, member, required, source, binding.where, member[KEYS.many] !== undefined);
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
