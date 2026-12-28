import { identityAnswer, identityQuestion, ruleAllows } from "./identity-inputs.js";
import { ref, type StepContext } from "./step-context.js";
import { KEYS, compareModes, interleave, isGapResource, isIdentitySource, isLoaded, shortMember, takesList, type IdentitySource, type ValueMember } from "@spotultra/server-core";
import { bindings, roles, states, valueKinds } from "./codes.js";
import { planningConfig } from "./config.js";
import { formInvalid } from "./request.js";
import { mapAllowedValue } from "./words.js";
import type { Binding, MemberForms, PlanningCorpus, Question, SelectSpec } from "./types.js";
import type { PlanCatalog } from "./build-catalog.js";
import type { PlanForms } from "./build-forms.js";
import type { PlanAnswers } from "./build-answers.js";
import type { PlanGraph } from "./build-graph.js";
import type { PlanSets } from "./build-sets.js";
import type { PlanInputRegistry, PlanFeedback } from "./build-state.js";
import { baseInput } from "./input-facts.js";
import type { PlanInputRelations } from "./build-input-relations.js";
import type { SourceSupply } from "./source-supply.js";
import { memberForms } from "./question-shape.js";

interface IdentityBindingsContext {
  readonly corpus: Pick<PlanningCorpus, "enumChoices" | "valueSource">;
  readonly registry: Pick<PlanInputRegistry, "record">;
  readonly graph: Pick<PlanGraph, "defer" | "unfilter">;
  readonly sets: Pick<PlanSets, "compatible" | "registerIdentity" | "registerListInput" | "sameAsCandidates">;
  readonly catalog: Pick<PlanCatalog, "listOf">;
  readonly forms: Pick<PlanForms, "answeredConditions" | "listConditions">;
  readonly answers: Pick<PlanAnswers, "answer" | "given">;
  readonly feedback: Pick<PlanFeedback, "ask" | "block">;
  readonly relations: Pick<PlanInputRelations, "deferRecordMember" | "deferSameAs">;
  readonly supply: Pick<SourceSupply, "offered" | "selectSet" | "suppliable" | "supplied">;
}

export interface AwaitedIdentity {
  readonly ref: string;
  readonly source: IdentitySource;
}

export class IdentityBindings {
  constructor(private readonly ports: IdentityBindingsContext) {}

  async identity(context: StepContext, member: ValueMember, required: boolean): Promise<void> {
    const source = member[KEYS.source] as IdentitySource;
    const key = ref(context.key, member[KEYS.member]);
    this.ports.sets.registerIdentity(key, source);
    if (member[KEYS.many] !== undefined) this.ports.sets.registerListInput(key);
    const answer = this.ports.answers.answer(key);
    if (member[KEYS.member].includes(planningConfig.refs.element_list_marker) && context.form.takesArray(member[KEYS.member]) === true && (required || answer !== undefined)) this.ports.feedback.block(key, planningConfig.texts.blocked_list_in_row);
    if (answer === undefined) {
      if (await this.ports.supply.supplied(context, member, required, source, takesList(member), member[KEYS.many] !== undefined)) return;
      const carried = required && this.ports.supply.offered(key) ? undefined : await this.carriedParent(context, member, source);
      if (carried !== undefined) {
        this.ports.registry.record(baseInput(context, member, required, states.same_record, { binding: { kind: bindings.same_record, anchor: carried.anchor, record_member: carried.record_member } }));
        this.ports.graph.unfilter(carried.anchor, carried.input);
        return;
      }
      if (!required) { this.ports.registry.record(baseInput(context, member, required, states.left_out)); return; }
      this.ports.registry.record(baseInput(context, member, required, states.unresolved));
      this.ports.feedback.ask(await this.question(context, member, source));
      return;
    }
    if (answer.from_record !== undefined) {
      this.ports.relations.deferRecordMember({ ref: key, anchor: answer.from_record.set, member: answer.from_record.member, listOf: (anchor) => this.ports.catalog.listOf(anchor) });
      this.ports.registry.record(baseInput(context, member, required, states.same_record, { binding: { kind: bindings.same_record, anchor: answer.from_record.set, record_member: answer.from_record.member } }));
      return;
    }
    const binding = identityAnswer(context, member, source, answer, (source) => this.ports.catalog.listOf(source));
    if (binding.kind === bindings.same_as) {
      this.ports.relations.deferSameAs({ ref: key, target: binding.ref });
      this.ports.registry.record(baseInput(context, member, required, states.same_as, { binding }));
      return;
    }
    if (binding.kind === bindings.set) {
      const list = this.ports.catalog.listOf(source);
      if (list !== undefined) await this.ports.forms.answeredConditions(source, list);
      await this.ports.supply.selectSet(context, member, required, source, binding.where, member[KEYS.many] !== undefined);
      return;
    }
    for (const spec of binding.kind === bindings.each ? binding.elements : [binding]) await this.checkRecordRules(key, member, source, spec);
    this.ports.registry.record(baseInput(context, member, required, binding.kind === bindings.each ? states.each : states.stated, { binding }));
    if (binding.kind === bindings.each || binding.token === undefined) this.ports.graph.defer({ ref: key, consumer: context.key, depth: context.depth, source, role: roles.lookup });
  }

  private async checkRecordRules(key: string, member: ValueMember, source: IdentitySource, { match }: SelectSpec): Promise<void> {
    for (const entry of source[KEYS.select_by] ?? []) {
      const stated = match?.[entry[KEYS.member]];
      if (stated === undefined) continue;
      const { values, deprecated_values: deprecated } = await this.ports.corpus.enumChoices(entry[KEYS.enum_ref]);
      const value = mapAllowedValue(stated, [...values, ...(deprecated ?? []).map((held) => held.value)]);
      if (value !== undefined && !ruleAllows(entry[KEYS.member], member[KEYS.records])(value)) formInvalid(key, interleave(planningConfig.errors.reasons.record_type_refused, [shortMember(source[KEYS.records], entry[KEYS.member]), JSON.stringify(value)]));
    }
  }

  async searched(context: StepContext, member: ValueMember, required: boolean, binding: Extract<Binding, { readonly kind: "searched" }>): Promise<void> {
    const key = ref(context.key, member[KEYS.member]);
    const source = member[KEYS.source];
    if (member[KEYS.kind] !== valueKinds.identity || !isIdentitySource(source)) {
      this.ports.registry.record(baseInput(context, member, required, required ? states.blocked : states.left_out));
      if (required) this.ports.feedback.block(key, interleave(planningConfig.texts.blocked_search_each, [key]));
      return;
    }
    if (Object.hasOwn(this.ports.answers.given, key)) { await this.identity(context, member, required); return; }
    this.ports.registry.record(baseInput(context, member, required, states.searched, { binding }));
    this.ports.graph.defer({ ref: binding.step, consumer: context.key, depth: context.depth, source, role: roles.search });
  }

  async answerForms(context: StepContext, member: ValueMember, earlier: readonly AwaitedIdentity[]): Promise<MemberForms | undefined> {
    const source = member[KEYS.source] as IdentitySource;
    if (this.ports.supply.suppliable(context, member, true, source, takesList(member)) || await this.carriedParent(context, member, source) !== undefined) return undefined;
    return memberForms(await this.question(context, member, source, earlier));
  }

  private async question(context: StepContext, member: ValueMember, source: IdentitySource, earlier: readonly AwaitedIdentity[] = []): Promise<Question> {
    const list = this.ports.catalog.listOf(source);
    const enumChoices = await Promise.all((source[KEYS.select_by] ?? []).map((entry) => this.ports.corpus.enumChoices(entry[KEYS.enum_ref])));
    const listed = list !== undefined ? { conditions_in: await this.ports.forms.listConditions(source, list) } : undefined;
    const order = new Map(context.loaded.document[KEYS.members].map((entry, index) => [ref(context.key, entry[KEYS.member]), index]));
    const awaited = earlier.filter((other) => this.ports.sets.compatible(source, other.source)).map((other) => other.ref);
    const candidates = [...this.ports.sets.sameAsCandidates(ref(context.key, member[KEYS.member]), source), ...awaited].sort((left, right) => (order.get(left) ?? -1) - (order.get(right) ?? -1));
    return identityQuestion(context, member, source, { list, enumChoices, listed, candidates });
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
