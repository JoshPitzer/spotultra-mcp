import { listLabel, matchNames, namesRecord, selectSpec } from "./identity-inputs.js";
import { checkStated, checkStatedItems, inputLabel, longestText, personQuestion, type PersonPrompt } from "./input-forms.js";
import { elementStep, lookupListRef, pooledRef, poolSteps, ref, sourceKey } from "./references.js";
import type { StepContext } from "./step-context.js";
import { KEYS, interleave, isAnyOfLookup, isSourceLookup, takesList, type IdentitySource, type JsonObject, type ValueMember } from "@spotultra/server-core";
import { bindings, choiceStatuses, roles, states } from "./codes.js";
import { planningConfig } from "./config.js";
import { formInvalid, selectedSet, setWhere } from "./request.js";
import type { Answer, ElementLookup, MemberForms, Remedy, SelectSpec } from "./types.js";
import type { PlanCatalog } from "./build-catalog.js";
import type { PlanAnswers } from "./build-answers.js";
import type { PlanGraph } from "./build-graph.js";
import type { PlanFeedback, PlanInputRegistry } from "./build-state.js";
import type { PlanSets } from "./build-sets.js";
import type { PlanInputRelations } from "./build-input-relations.js";
import type { SourceSupply } from "./source-supply.js";
import { baseInput } from "./input-facts.js";
import type { Known } from "./build-types.js";
import { uncheckedInput, type PersonBinding } from "./bind-person.js";
import { elementLevels, elementLookupAnswer, firstAt, statedLeaves, withAt, type ElementAnswer } from "./element-answers.js";
import { lookupSources, unionNames, type LookupSources, type MemberLookup, type Resolution } from "./lookup-sources.js";
import { memberForms } from "./question-shape.js";

const { answers: names, errors, refs, texts } = planningConfig;
const reasons = errors.reasons;

interface ElementPrompt {
  readonly says: string;
  readonly forms: JsonObject;
}

interface ListChoice {
  readonly key: string;
  readonly sources: readonly IdentitySource[];
}

const awaitedChoices: readonly string[] = [choiceStatuses.awaiting, choiceStatuses.required];
const scalarPrompt: ElementPrompt = { says: "", forms: {} };

interface LookupBindingsContext {
  readonly registry: Pick<PlanInputRegistry, "record">;
  readonly answers: Pick<PlanAnswers, "markUsed" | "peek" | "writtenListOf">;
  readonly catalog: Pick<PlanCatalog, "listOf">;
  readonly graph: Pick<PlanGraph, "defer">;
  readonly feedback: Pick<PlanFeedback, "ask">;
  readonly person: PersonBinding;
  readonly sets: Pick<PlanSets, "identitySources" | "registerIdentity">;
  readonly relations: Pick<PlanInputRelations, "deferSameAs">;
  readonly supply: Pick<SourceSupply, "selectSet" | "suppliable" | "supplied">;
  readonly sources: LookupSources;
}

export class LookupBindings {
  constructor(private readonly ports: LookupBindingsContext) {}

  async member(context: StepContext, member: ValueMember, required: boolean, known: Known, exact: boolean): Promise<void> {
    const lookup = member[KEYS.lookup];
    if (lookup === undefined) { this.ports.person(context, member, required, exact); return; }
    const levels = elementLevels(context, member);
    if (levels === 0) await this.scalar(context, member, required, lookup, known, exact);
    else await this.elements(context, member, required, lookup, known, exact, levels);
  }

  private async scalar(context: StepContext, member: ValueMember, required: boolean, lookup: MemberLookup, known: Known, exact: boolean): Promise<void> {
    const key = ref(context.key, member[KEYS.member]);
    const given = this.ports.answers.peek(key);
    const listKey = lookupListRef(key);
    if (given !== undefined && (selectedSet(given.set) || given.same_as !== undefined)) { await this.chosen(context, member, required, lookup, known, given, false); return; }
    if (given === undefined || !namesRecord(given)) {
      const found = await this.ports.sources.resolve(context, member, lookup, known, [], undefined, key);
      if (given !== undefined) this.ports.person(context, member, required, exact, this.ports.sources.unchecked(lookup, found));
      else if (!await this.supplied(context, member, required, lookup, found, false)) this.unanswered(context, member, required, exact, known, found, scalarPrompt);
      return;
    }
    this.ports.answers.markUsed(key);
    const found = await this.ports.sources.resolve(context, member, lookup, known, [], given.match, key);
    if (given.match === undefined && this.asked(context, member, required, [{ key: listKey, sources: found.sources ?? [] }])) return;
    const sources = this.ports.sources.fits(context, key, found);
    const [single, ...others] = sources;
    if (!others.length) this.ports.sets.registerIdentity(key, single!);
    const spec = this.pooled(key, given, sources);
    this.ports.registry.record(baseInput(context, member, required, states.stated, { binding: { kind: bindings.select, ...spec } }));
    this.deferPool(context, member, spec, sources);
  }

  private pooled(key: string, answer: Answer, sources: readonly IdentitySource[]): SelectSpec {
    const listFor = (listed: IdentitySource) => this.ports.catalog.listOf(listed);
    const [first, ...rest] = sources;
    const spec = selectSpec(key, answer, first!, listFor);
    return rest.length ? { ...spec, pool: rest.map((source) => selectSpec(pooledRef(key, source), answer, source, listFor)) } : spec;
  }

  private deferPool(context: StepContext, member: ValueMember, spec: SelectSpec & { readonly at?: readonly number[] }, sources: readonly IdentitySource[]): void {
    const placed = { serves: ref(context.key, member[KEYS.member]), ...(spec.at === undefined ? {} : { at: spec.at }) };
    poolSteps(spec).forEach((step, index) => this.ports.graph.defer({ ref: step, ...placed, consumer: context.key, depth: context.depth, source: sources[index]!, role: roles.lookup }));
  }

  private async elements(context: StepContext, member: ValueMember, required: boolean, lookup: MemberLookup, known: Known, exact: boolean, levels: number): Promise<void> {
    const key = ref(context.key, member[KEYS.member]);
    const given = this.ports.answers.peek(key);
    if (given !== undefined && selectedSet(given.set)) {
      if (levels > 1) formInvalid(key, reasons.set_not_allowed);
      await this.chosen(context, member, required, lookup, known, given, true);
      return;
    }
    const first = await this.ports.sources.resolve(context, member, lookup, known, firstAt(levels));
    if (given === undefined) {
      if (!await this.supplied(context, member, required, lookup, first, true)) this.unanswered(context, member, required, exact, known, first, this.elementPrompt(key));
      return;
    }
    const unchecked = this.ports.sources.unchecked(lookup, first);
    const parsed = elementLookupAnswer(key, given, levels);
    if (parsed === undefined) { this.ports.person(context, member, required, exact, unchecked); return; }
    this.ports.answers.markUsed(key);
    const answer = this.settled(key, parsed);
    this.check(context, member, key, answer, exact, unchecked.remedy);
    if (!answer.matches.length) {
      this.ports.registry.record(baseInput(context, member, required, states.stated, { binding: { kind: bindings.value, value: answer.value }, ...uncheckedInput(member, unchecked) }));
      return;
    }
    const found: { readonly lookup: ElementLookup; readonly sources: readonly IdentitySource[] }[] = [];
    const lists: ListChoice[] = [];
    for (const entry of answer.matches) {
      const step = elementStep(key, entry.at);
      const chosen = this.ports.answers.peek(step) ?? { match: entry.match };
      if (!namesRecord(chosen)) formInvalid(step, reasons.element_forms);
      this.ports.answers.markUsed(step);
      const listKey = lookupListRef(step);
      const resolved = await this.ports.sources.resolve(context, member, lookup, known, entry.at, chosen.match ?? entry.match, step);
      const fitting = resolved.sources ?? [];
      if (chosen.match === undefined && fitting.length > 1) { lists.push({ key: listKey, sources: fitting }); continue; }
      const sources = this.ports.sources.fits(context, step, resolved);
      found.push({ lookup: { ...this.pooled(step, chosen, sources), at: entry.at }, sources });
    }
    for (const entry of found) this.deferPool(context, member, entry.lookup, entry.sources);
    if (this.asked(context, member, required, lists)) return;
    const plain = statedLeaves(answer.value, answer.matches).length ? uncheckedInput(member, unchecked) : {};
    this.ports.registry.record(baseInput(context, member, required, states.stated, { binding: { kind: bindings.elements, value: answer.value, lookups: found.map((entry) => entry.lookup) }, ...plain }));
  }

  private async supplied(context: StepContext, member: ValueMember, required: boolean, lookup: MemberLookup, found: Resolution, fills: boolean): Promise<boolean> {
    const acceptsList = this.acceptsList(context, member);
    for (const source of this.supplySources(lookup, found)) if (await this.ports.supply.supplied(context, member, required, source, acceptsList, fills)) return true;
    return false;
  }

  private suppliable(context: StepContext, member: ValueMember, required: boolean, lookup: MemberLookup, found: Resolution): boolean {
    const acceptsList = this.acceptsList(context, member);
    return this.supplySources(lookup, found).some((source) => this.ports.supply.suppliable(context, member, required, source, acceptsList));
  }

  private acceptsList(context: StepContext, member: ValueMember): boolean {
    return takesList(member) || context.form.takesArray(member[KEYS.member]) === true;
  }

  private supplySources(lookup: MemberLookup, found: Resolution): readonly IdentitySource[] {
    return isSourceLookup(lookup) || isAnyOfLookup(lookup) ? lookupSources(lookup) : found.sources ?? [];
  }

  private async chosen(context: StepContext, member: ValueMember, required: boolean, lookup: MemberLookup, known: Known, given: Answer, fills: boolean): Promise<void> {
    const key = ref(context.key, member[KEYS.member]);
    const where = setWhere(given.set);
    const listKey = lookupListRef(key);
    this.ports.answers.markUsed(key);
    const target = given.same_as === undefined ? undefined : this.ports.sets.identitySources.get(given.same_as);
    const settled = target === undefined ? undefined : lookupSources(lookup).find((source) => sourceKey(source) === sourceKey(target));
    const found: Resolution = settled === undefined ? await this.ports.sources.resolveSet(context, member, lookup, known, where, key) : { sources: [settled] };
    if (this.asked(context, member, required, [{ key: listKey, sources: found.sources ?? [] }])) return;
    const source = this.ports.sources.named(context, key, found);
    this.ports.sets.registerIdentity(key, source);
    if (given.same_as === undefined) { await this.ports.supply.selectSet(context, member, required, source, where, fills); return; }
    this.ports.relations.deferSameAs({ ref: key, target: given.same_as });
    this.ports.registry.record(baseInput(context, member, required, states.same_as, { binding: { kind: bindings.same_as, ref: given.same_as } }));
  }

  private settled(key: string, answer: ElementAnswer): ElementAnswer {
    let value = answer.value;
    const matches = answer.matches.filter((entry) => {
      const step = elementStep(key, entry.at);
      const stated = this.ports.answers.peek(step)?.value;
      if (stated === undefined) return true;
      this.ports.answers.markUsed(step);
      this.ports.answers.markUsed(lookupListRef(step));
      value = withAt(value, entry.at, stated);
      return false;
    });
    return { value, matches, absent: answer.absent };
  }

  private asked(context: StepContext, member: ValueMember, required: boolean, lists: readonly ListChoice[]): boolean {
    const open = lists.filter((list) => list.sources.length > 1);
    if (!open.length) return false;
    this.ports.registry.record(baseInput(context, member, required, states.unresolved));
    for (const list of open) this.ports.feedback.ask(this.ports.sources.listQuestion(context, member, list.key, list.sources));
    return true;
  }

  private check(context: StepContext, member: ValueMember, key: string, answer: ElementAnswer, exact: boolean, remedy: Remedy): void {
    const stated = statedLeaves(answer.value, answer.matches);
    if (answer.matches.length && context.form.takesArray(member[KEYS.member]) === true) checkStatedItems(context, member, key, stated, exact, remedy);
    else checkStated(context, member, key, answer.value, stated, exact, remedy);
  }

  private elementPrompt(key: string): ElementPrompt {
    return this.ports.answers.writtenListOf(key) === undefined ? { says: texts.elements_lookup_says, forms: { [names.modes.each]: true } } : { says: texts.written_list_lookup_says, forms: {} };
  }

  async answerForms(context: StepContext, member: ValueMember, required: boolean, known: Known): Promise<MemberForms | undefined> {
    const lookup = member[KEYS.lookup];
    if (lookup === undefined) return Object.keys(longestText(context.form, member[KEYS.member])).length ? memberForms(personQuestion(context, member)) : undefined;
    const key = ref(context.key, member[KEYS.member]);
    const levels = elementLevels(context, member);
    const found = await this.ports.sources.resolve(context, member, lookup, known, levels === 0 ? [] : firstAt(levels));
    if (this.suppliable(context, member, required, lookup, found)) return undefined;
    const prompt = this.offered(context, member, found, levels === 0 ? scalarPrompt : this.elementPrompt(key));
    return prompt === undefined ? undefined : memberForms(personQuestion(context, member, undefined, prompt));
  }

  private offered(context: StepContext, member: ValueMember, found: Resolution, { says, forms }: ElementPrompt): PersonPrompt | undefined {
    const label = inputLabel(context, member[KEYS.member]);
    const [single, ...rest] = found.sources ?? [];
    if (single === undefined) return undefined;
    const several = rest.length > 0;
    const sources = [single, ...rest];
    const ask = several ? interleave(texts.any_of_lookup_ask, [label, sources.map(listLabel).join(texts.list_separator)]) : found.kind === undefined ? interleave(texts.source_lookup_ask, [label, listLabel(single)]) : interleave(texts.lookup_ask, [found.kind, label, listLabel(single)]);
    const offered = several ? { [refs.replies.match_by_list]: Object.fromEntries(sources.map((source) => [sourceKey(source), matchNames(source)])) } : { match: unionNames(sources) };
    return { ask: ask + says, forms: { ...offered, ...forms } };
  }

  private unanswered(context: StepContext, member: ValueMember, required: boolean, exact: boolean, known: Known, found: Resolution, prompt: ElementPrompt): void {
    const offered = this.offered(context, member, found, prompt);
    if (offered !== undefined) { this.ports.person(context, member, required, exact, offered); return; }
    if (found.off !== undefined) { this.ports.person(context, member, required, exact, { ask: found.off, note: found.off }); return; }
    if (found.unknown !== undefined && required && this.awaited(context, found.unknown, known)) { this.ports.registry.record(baseInput(context, member, required, states.awaiting_choice)); return; }
    this.ports.person(context, member, required, exact);
  }

  private awaited(context: StepContext, by: string, known: Known): boolean {
    const sibling = context.loaded.document[KEYS.members].find((entry) => entry[KEYS.member] === by);
    const choice = known.choices.get(by);
    return sibling?.[KEYS.required] === true || choice !== undefined && awaitedChoices.includes(choice);
  }
}
