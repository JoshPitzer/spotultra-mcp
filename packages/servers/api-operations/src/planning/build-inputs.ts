import { IdentityBindings, type AwaitedIdentity } from "./bind-identity.js";
import { FixedBindings } from "./bind-fixed.js";
import { PersonBindings } from "./bind-person.js";
import { SameRecordBindings } from "./bind-same-record.js";
import { OptionBindings } from "./bind-option.js";
import { RuntimeBindings } from "./bind-runtime.js";
import { GapBindings } from "./bind-gap.js";
import { LookupBindings } from "./bind-lookup.js";
import { LookupSources } from "./lookup-sources.js";
import { FromInputsBindings } from "./bind-from-inputs.js";
import { DefaultBindings } from "./bind-default.js";
import { SourceSupply } from "./source-supply.js";
import { ReturnedBindings } from "./bind-returned.js";
import { ownSource } from "./identity-inputs.js";
import { inputLabel, isExternalGap } from "./input-forms.js";
import { placeLabel } from "./own-lists.js";
import { choiceMembers } from "./question-shape.js";
import { choiceRefAt } from "./references.js";
import { ref, type StepContext } from "./step-context.js";
import { KEYS, interleave, isUnder, slotKeyOf, slotKeysWithin, sourcesConfig, type IdentitySource, type JsonObject, type JsonValue, type ValueMember } from "@spotultra/server-core";
import { appliedModes, bindings, choiceStatuses, groupRules, questionKinds, states, valueKinds, wholeSet } from "./codes.js";
import { planningConfig } from "./config.js";
import { branchConflict, formInvalid, selectedSet } from "./request.js";
import { PlanRefusal, type Answer, type Binding, type MemberForms, type OwnPlace, type PlanInput, type PlanningCorpus, type ReadConditions, type ProposedBinding, type Question, type ReturnedField } from "./types.js";
import type { PlanCatalog } from "./build-catalog.js";
import type { PlanForms } from "./build-forms.js";
import type { PlanAnswers } from "./build-answers.js";
import type { PlanConditions } from "./build-conditions.js";
import type { PlanGraph } from "./build-graph.js";
import type { PlanSets } from "./build-sets.js";
import type { PlanInputRegistry, PlanFeedback } from "./build-state.js";
import { containerOf, baseInput, isComposed, isWithin } from "./input-facts.js";
import { PlanInputRelations } from "./build-input-relations.js";
import type { Known } from "./build-types.js";

const { errors, limits, refs, texts } = planningConfig;
const reasons = errors.reasons;
const contentChoiceKind: ValueMember["kind"] = valueKinds.fixed_values;
const contentKind: ValueMember["kind"] = valueKinds.person;

export class PlanInputPlanner {
  private readonly relations: PlanInputRelations;
  private readonly identityBindings: IdentityBindings;
  private readonly fixedBindings: FixedBindings;
  private readonly personBindings: PersonBindings;
  private readonly sameRecordBindings: SameRecordBindings;
  private readonly optionBindings: OptionBindings;
  private readonly runtimeBindings: RuntimeBindings;
  private readonly gapBindings: GapBindings;
  private readonly lookupBindings: LookupBindings;
  private readonly fromInputsBindings: FromInputsBindings;
  private readonly defaultBindings: DefaultBindings;
  private readonly supply: SourceSupply;
  private readonly returnedBindings: ReturnedBindings;

  private readonly _personQuestions: { readonly ref: string; readonly step: string; readonly question: Question }[] = [];
  private readonly _readConditions: ReadConditions[] = [];
  private readonly _answeredReads: Pick<ReadConditions, "ref" | "conditions_in">[] = [];
  private readonly _proposals: ProposedBinding[] = [];
  private readonly _unanswerable = new Set<string>();
  private readonly _exclusive: (readonly string[])[] = [];
  private readonly _offers = new Map<string, readonly ReturnedField[]>();
  private readonly _fixedOptions = new Map<string, { readonly view: JsonObject; readonly instruction?: string }>();

  get personQuestions(): readonly { readonly ref: string; readonly step: string; readonly question: Question }[] { return this._personQuestions; }
  get readConditions(): readonly ReadConditions[] { return this._readConditions; }
  get answeredReads(): readonly Pick<ReadConditions, "ref" | "conditions_in">[] { return this._answeredReads; }
  get proposals(): readonly ProposedBinding[] { return this._proposals; }
  get exclusive(): readonly (readonly string[])[] { return this._exclusive; }
  get offers(): ReadonlyMap<string, readonly ReturnedField[]> { return this._offers; }
  get fixedOptions(): ReadonlyMap<string, { readonly view: JsonObject; readonly instruction?: string }> { return this._fixedOptions; }

  constructor(corpus: Pick<PlanningCorpus, "enumChoices" | "form" | "lookupEnabled" | "operation" | "valueSource">, private readonly registry: Pick<PlanInputRegistry, "byRef" | "inputs" | "record" | "reopen" | "replace">, private readonly graph: Pick<PlanGraph, "defer" | "deferredSource" | "earlierGoals" | "earlierProducer" | "feedsContent" | "holder" | "holds" | "recordGoalContext" | "addOwn" | "steps" | "unfilter">, sets: Pick<PlanSets, "compatible" | "groupOf" | "holdsList" | "identitySources" | "registerIdentity" | "registerListInput" | "resolveSameAs" | "sameAsCandidates" | "select">, catalog: Pick<PlanCatalog, "allowedValues" | "listOf">, private readonly forms: Pick<PlanForms, "answeredConditions" | "clarify" | "fixedQuestion" | "listConditions" | "memberGroupQuestion" | "offeredValues" | "requiredGroupQuestion" | "withMemberForms">, private readonly answers: Pick<PlanAnswers, "answer" | "choiceStatus" | "close" | "credentials" | "dormant" | "elementLists" | "elements" | "given" | "lookupKind" | "markUsed" | "opens" | "peek" | "read" | "setAside" | "writtenListOf">, private readonly feedback: Pick<PlanFeedback, "ask" | "attempt" | "block" | "questions" | "removeAt" | "replaceAt" | "wrong">, private readonly compiler: Pick<PlanConditions, "conditions">) {
    this.relations = new PlanInputRelations(registry, graph, sets, feedback, this._personQuestions);
    this.supply = new SourceSupply({ registry, graph, sets, catalog, answers, compiler, relations: this.relations, proposals: this._proposals, offers: this._offers });
    this.identityBindings = new IdentityBindings({ corpus, registry, graph, sets, catalog, forms, answers, feedback, relations: this.relations, supply: this.supply });
    this.fixedBindings = new FixedBindings({ registry, catalog, forms, answers, elements: answers.elements, feedback, unanswerable: this._unanswerable, fixedOptions: this._fixedOptions });
    this.personBindings = new PersonBindings({ registry, answers, sets, relations: this.relations, filled: (key) => this.returnedBindings.files(key), personQuestions: this._personQuestions });
    this.sameRecordBindings = new SameRecordBindings({ registry, answers, unanswerable: this._unanswerable });
    this.optionBindings = new OptionBindings({ registry, answers, person: this.personBindings.person.bind(this.personBindings) });
    this.runtimeBindings = new RuntimeBindings({ registry, answers, graph, relations: this.relations, feedback, offers: this._offers, unanswerable: this._unanswerable, person: this.personBindings.person.bind(this.personBindings) });
    this.returnedBindings = new ReturnedBindings({ corpus, registry, graph, sets, answers, feedback, supply: this.supply, runtime: this.runtimeBindings });
    this.lookupBindings = new LookupBindings({ registry, answers, catalog, graph, feedback, sets, relations: this.relations, supply: this.supply, sources: new LookupSources({ corpus, answers, catalog }), person: this.personBindings.person.bind(this.personBindings) });
    this.fromInputsBindings = new FromInputsBindings({ registry, answers, unanswerable: this._unanswerable });
    this.defaultBindings = new DefaultBindings({ corpus, registry, graph, answers, sets });
    this.gapBindings = new GapBindings({ registry, answers, feedback, unanswerable: this._unanswerable, lookups: this.lookupBindings });
  }

  withdraw(refs: readonly string[]): void { for (const key of refs) this._unanswerable.add(key); }

  closed(input: PlanInput): boolean {
    return this._unanswerable.has(input.ref) || input.state === states.not_chosen && !this.answers.opens(input.ref);
  }

  async members(context: StepContext): Promise<void> {
    if (context.depth > limits.max_depth) throw new PlanRefusal(errors.plan_too_large.code, errors.plan_too_large.message);
    this.answers.credentials.secretInputs(context);
    await this.answers.read(context);
    if (context.goalIndex !== undefined) { this.graph.recordGoalContext(context); await this.answers.elementLists(context); await this.returnedBindings.prepare(context); }
    const presets = new Map<string, { value: JsonValue; answer?: Answer }>();
    const choices = await this.answers.choiceStatus(context, presets);
    const supplier = context.consumer !== undefined;
    const carried = this.content(context, presets);
    await this.feedback.attempt(() => { this.answers.credentials.sqlTokenSets(context, presets); });
    await this.feedback.attempt(() => { this.answers.credentials.sqlTokenSiblings(context); });
    const joined: ValueMember[] = [];
    const defaulted: { readonly member: ValueMember; readonly required: boolean }[] = [];
    const branchForms = new Map<string, MemberForms>();
    const kept: string[] = [];
    const awaited: (AwaitedIdentity & { readonly member: string })[] = [];
    for (const member of context.loaded.document[KEYS.members]) {
      await this.attempted(context, member, async () => {
        const key = ref(context.key, member[KEYS.member]);
        if (Object.hasOwn(this.answers.given, key)) this.answers.credentials.secretAnswer(context.form, member[KEYS.member], key, this.answers.given[key]!);
        if (carried.has(member[KEYS.member])) return;
        if (member[KEYS.kind] === valueKinds.from_inputs) { if (!supplier || member[KEYS.required]) joined.push(member); return; }
        const choice = choices.get(member[KEYS.member]) ?? choiceStatuses.free;
        const required = member[KEYS.required] || choice === choiceStatuses.required;
        const bound = context.bound.get(member[KEYS.member]);
        if (supplier && !required && bound === undefined) return;
        if (choice === choiceStatuses.not_chosen) {
          if (this.answers.answer(key) !== undefined) branchConflict([key]);
          if (!supplier) this.registry.record(baseInput(context, member, required, states.not_chosen));
          return;
        }
        if (choice === choiceStatuses.awaiting && member[KEYS.kind] === contentChoiceKind && Object.hasOwn(this.answers.given, key)) { await this.member(context, member, required, { presets, choices }); return; }
        if (choice === choiceStatuses.awaiting) {
          if (this.answers.answer(key) !== undefined) kept.push(member[KEYS.member]);
          this.registry.record(baseInput(context, member, required, states.awaiting_choice));
          const asks = bound === undefined && !presets.has(member[KEYS.member]) && this.slotted(context, member) && this.requiredWhenChosen(context, member);
          const earlier = awaited.filter((other) => this.sharesBranch(context, other.member, member[KEYS.member]));
          const forms = asks ? await this.memberForms(context, member, { presets, choices }, earlier) : undefined;
          if (forms === undefined) return;
          branchForms.set(member[KEYS.member], forms);
          if (member[KEYS.kind] === valueKinds.identity) awaited.push({ member: member[KEYS.member], ref: key, source: member[KEYS.source] as IdentitySource });
          return;
        }
        if (this.feedback.wrong(key)) { this.registry.record(baseInput(context, member, required, states.unresolved)); return; }
        if (bound !== undefined) { await this.boundMember(context, member, required, bound); return; }
        const preset = presets.get(member[KEYS.member]);
        if (preset !== undefined) {
          if (preset.answer === undefined) { this.registry.record(baseInput(context, member, required, states.fixed, { binding: { kind: bindings.value, value: preset.value } })); return; }
          this.registry.record(baseInput(context, member, required, states.stated, { binding: { kind: bindings.value, value: preset.value } }));
          return;
        }
        if (!this.slotted(context, member)) {
          if (this.answers.answer(key) !== undefined) formInvalid(key, reasons.not_answerable);
          if (slotKeyOf(member[KEYS.member], context.form.server_keys) !== undefined) { this.registry.record(baseInput(context, member, required, states.fixed)); return; }
          this.registry.record(baseInput(context, member, required, required ? states.blocked : states.left_out));
          this._unanswerable.add(key);
          if (required) this.feedback.block(key, texts.blocked_sensitive);
          return;
        }
        if (this.defaultBindings.waits(member, this.answers.peek(key))) { defaulted.push({ member, required }); return; }
        await this.member(context, member, required, { presets, choices });
      });
    }
    for (const member of joined) await this.attempted(context, member, () => this.fromInputsBindings.joined(context, member, member[KEYS.required]));
    for (const { member, required } of defaulted) {
      await this.attempted(context, member, async () => {
        const outcome = await this.defaultBindings.bind(context, member, required);
        if (outcome.bound) return;
        await this.member(context, member, required, { presets, choices });
        if (outcome.form !== undefined) this.withDefaultForm(ref(context.key, member[KEYS.member]), outcome.form);
      });
    }
    this.withBranchForms(context, branchForms);
    this.withKeptAnswers(context, kept);
    this.markStated(context);
    await this.requiredGroups(context, { presets, choices });
    await this.memberGroups(context);
  }

  async boundMembers(context: StepContext): Promise<void> {
    for (const member of context.loaded.document[KEYS.members]) {
      const bound = context.bound.get(member[KEYS.member]);
      if (bound !== undefined) await this.boundMember(context, member, member[KEYS.required], bound);
    }
  }

  private async boundMember(context: StepContext, member: ValueMember, required: boolean, bound: Binding): Promise<void> {
    if (bound.kind === bindings.searched) { await this.identityBindings.searched(context, member, required, bound); return; }
    this.registry.record(baseInput(context, member, required, bound.kind === bindings.value ? states.fixed : states.context, { binding: bound }));
  }

  private requiredWhenChosen(context: StepContext, member: ValueMember): boolean {
    return member[KEYS.required] || (context.loaded.document[KEYS.choices] ?? []).some((choice) => choice[KEYS.branches].some((branch) => branch[KEYS.required].includes(member[KEYS.member])));
  }

  private sharesBranch(context: StepContext, left: string, right: string): boolean {
    return (context.loaded.document[KEYS.choices] ?? []).some((choice) => choice[KEYS.branches].some((branch) => branch[KEYS.members].includes(left) && branch[KEYS.members].includes(right)));
  }

  private async memberForms(context: StepContext, member: ValueMember, known: Known, earlier: readonly AwaitedIdentity[]): Promise<MemberForms | undefined> {
    if (member[KEYS.kind] === valueKinds.identity) return this.identityBindings.answerForms(context, member, earlier);
    if (member[KEYS.kind] === valueKinds.fixed_values) return this.fixedBindings.answerForms(context, member);
    if (!this.asksPerson(member)) return undefined;
    const lookup = member[KEYS.lookup];
    return lookup === undefined ? this.personBindings.answerForms(context, member) : this.lookupBindings.answerForms(context, member, true, lookup, known);
  }

  private withBranchForms(context: StepContext, forms: ReadonlyMap<string, MemberForms>): void {
    if (!forms.size) return;
    const prefix = ref(context.key, refs.choice_marker);
    const required = new Set(context.loaded.document[KEYS.members].filter((member) => member[KEYS.required]).map((member) => member[KEYS.member]));
    this.feedback.questions.forEach((question, index) => {
      if (question.kind === questionKinds.choice && question.ref.startsWith(prefix)) this.feedback.replaceAt(index, this.forms.withMemberForms(question, forms, required));
    });
  }

  private withKeptAnswers(context: StepContext, kept: readonly string[]): void {
    const prefix = ref(context.key, refs.choice_marker);
    const asked = this.feedback.questions.map((question, index) => ({ question, index })).filter(({ question }) => question.kind === questionKinds.choice && question.ref.startsWith(prefix));
    for (const { question, index } of asked) {
      const own = kept.filter((member) => (asked.find((entry) => choiceMembers(entry.question).includes(member)) ?? asked[0])?.index === index);
      if (own.length) this.feedback.replaceAt(index, { ...question, note: (question.note ?? question.ask) + texts.sentence_separator + interleave(texts.choice_kept, [own.map((member) => ref(context.key, member)).join(texts.list_separator)]) });
    }
  }

  private withDefaultForm(key: string, form: JsonObject): void {
    const index = this._personQuestions.findIndex((entry) => entry.ref === key);
    const entry = this._personQuestions[index];
    if (entry === undefined) return;
    this._personQuestions[index] = { ...entry, question: { ...entry.question, answer_forms: { ...entry.question.answer_forms, [refs.replies.default]: form } } };
  }

  private markStated(context: StepContext): void {
    for (const input of this.registry.inputs) {
      const { absent, word, shown } = (input.step === context.key ? this.answers.given[input.ref] : undefined) ?? {};
      if (absent?.length || word !== undefined) this.registry.replace({ ...input, ...(absent?.length ? { absent } : {}), ...(word === undefined ? {} : { mapped_from: word }), ...(shown === undefined ? {} : { shown_as: shown }) });
    }
  }

  private async attempted(context: StepContext, member: ValueMember, unit: () => void | Promise<void>): Promise<void> {
    if (!await this.feedback.attempt(unit) && !this.registry.byRef.has(ref(context.key, member[KEYS.member]))) this.registry.record(baseInput(context, member, member[KEYS.required], states.unresolved));
  }

  private given(input: PlanInput): boolean {
    const absent: readonly string[] = [states.left_out, states.not_chosen, states.awaiting_choice];
    return !absent.includes(input.state) && !isComposed(input);
  }

  private async memberGroups(context: StepContext): Promise<void> {
    const own = this.registry.inputs.filter((input) => input.step === context.key);
    for (const group of context.form.member_groups) {
      const chosen = group.addresses.filter((address) => own.some((input) => isWithin(input.member, address) && this.given(input)));
      const keys = group.addresses.map((address) => ref(context.key, address));
      if (!await this.feedback.attempt(() => { if (chosen.length > 1) branchConflict(chosen.map((address) => ref(context.key, address))); })) continue;
      if (chosen.length === 1) {
        for (const address of group.addresses.filter((other) => !chosen.includes(other))) this.close(context, address);
        continue;
      }
      if (group.choose === groupRules.exactly_one) this.feedback.ask(this.forms.memberGroupQuestion(context, group.addresses));
      else this._exclusive.push(keys);
    }
  }

  private close(context: StepContext, address: string): void {
    this.answers.close(context.key, address);
    for (const input of this.registry.inputs) {
      if (input.step === context.key && input.state === states.left_out && isWithin(input.member, address)) this.registry.replace({ ...input, state: states.not_chosen });
    }
  }

  private openAlone(context: StepContext, member: ValueMember): boolean {
    return !context.bound.has(member[KEYS.member]) && this.registry.byRef.get(ref(context.key, member[KEYS.member]))?.state === states.left_out;
  }

  private async requiredGroups(context: StepContext, known: Known): Promise<void> {
    const marker = sourcesConfig.addresses.array_marker;
    const given = (member: string): boolean => {
      const input = this.registry.byRef.get(ref(context.key, member));
      return input !== undefined && this.given(input);
    };
    const members = context.loaded.document[KEYS.members].filter((member) => member[KEYS.kind] !== valueKinds.from_inputs);
    for (const group of context.form.required_groups) {
      const under = members.filter((member) => isWithin(member[KEYS.member], group.address) && !this._unanswerable.has(ref(context.key, member[KEYS.member])));
      if (this.registry.inputs.some((input) => input.step === context.key && input.state !== states.left_out && input.state !== states.not_chosen && (isUnder(group.address, input.member) || isWithin(input.member, group.address)))) continue;
      const at = group.address.lastIndexOf(marker);
      const parent = !group.always ? containerOf(group.address) : at < 0 ? undefined : group.address.slice(0, at + marker.length);
      const needed = parent === undefined ? group.always : parent.length > 0 && members.some((member) => member[KEYS.member].startsWith(parent) && given(member[KEYS.member]));
      if (!needed) continue;
      const key = ref(context.key, refs.required_marker + group.address);
      const label = inputLabel(context, group.address);
      if (!under.length) { this.feedback.block(key, interleave(texts.blocked_required_group, [label])); continue; }
      const [only, ...others] = under;
      if (only !== undefined && !others.length && this.openAlone(context, only)) {
        this.registry.reopen(ref(context.key, only[KEYS.member]));
        await this.attempted(context, only, () => this.member(context, only, true, known));
        continue;
      }
      this.feedback.ask(this.forms.requiredGroupQuestion(context, key, label, under.map((member) => member[KEYS.member])));
    }
  }

  private content(context: StepContext, presets: ReadonlyMap<string, unknown>): ReadonlySet<string> {
    const carried = new Set<string>();
    if (context.goalIndex === undefined) return carried;
    for (const entry of context.loaded.document[KEYS.content] ?? []) {
      const producers = this.graph.earlierProducer(context, entry[KEYS.handed_over_by].map((handOver) => handOver[KEYS.operation]));
      if (!producers.length) continue;
      if (slotKeyOf(entry[KEYS.input], context.form.slot_keys) === undefined && slotKeysWithin(entry[KEYS.input], context.form.slot_keys).length === 0) continue;
      const under = context.loaded.document[KEYS.members].filter((member) => isUnder(member[KEYS.member], entry[KEYS.input]));
      const known = (member: ValueMember): boolean => Object.hasOwn(this.answers.given, ref(context.key, member[KEYS.member])) || context.bound.has(member[KEYS.member]) || presets.has(member[KEYS.member]);
      const excluded = context.form.member_groups.filter((group) => group.addresses.some((address) => isUnder(entry[KEYS.input], address))).flatMap((group) => group.addresses).filter((address) => !isUnder(entry[KEYS.input], address));
      const stated = under.some(known) || context.loaded.document[KEYS.members].some((member) => excluded.some((address) => isWithin(member[KEYS.member], address)) && known(member));
      const within = (context.loaded.document[KEYS.choices] ?? []).filter((choice) => isUnder(choice[KEYS.at], entry[KEYS.input]) || isUnder(entry[KEYS.input], choice[KEYS.at])).map((choice) => choiceRefAt(context.key, choice[KEYS.at]));
      if (stated || within.some((choiceRef) => Object.hasOwn(this.answers.given, choiceRef))) continue;
      for (let index = this.feedback.questions.length - 1; index >= 0; index -= 1) if (within.includes(this.feedback.questions[index]!.ref)) this.feedback.removeAt(index);
      for (const member of under) carried.add(member[KEYS.member]);
      const key = ref(context.key, entry[KEYS.input]);
      const input = { ref: key, step: context.key, member: entry[KEYS.input], kind: contentKind, required: under.some((member) => member[KEYS.required]) };
      if (producers.length > 1) {
        this.registry.record({ ...input, state: states.blocked });
        this.feedback.block(key, interleave(texts.blocked_hand_over, [producers.join(texts.list_separator)]));
        continue;
      }
      this.answers.close(context.key, entry[KEYS.input]);
      const step = producers[0]!;
      const handOver = entry[KEYS.handed_over_by].find((candidate) => candidate[KEYS.operation] === this.graph.steps.get(step)!.operation)!;
      const returns = handOver[KEYS.returns];
      this.registry.record({ ...input, state: states.supplied_by_step, binding: { kind: bindings.hand_over, step, returns, ...(handOver[KEYS.carries] === undefined ? {} : { carries: handOver[KEYS.carries] }) } });
      this._proposals.push({ ref: key, step, content: { instead: under.map((member) => ref(context.key, member[KEYS.member])) } });
    }
    return carried;
  }

  private slotted(context: StepContext, member: ValueMember): boolean {
    return slotKeyOf(member[KEYS.member], context.form.slot_keys) !== undefined || slotKeysWithin(member[KEYS.member], context.form.slot_keys).length > 0;
  }

  private asksPerson(member: ValueMember): boolean {
    return member[KEYS.kind] === valueKinds.person || member[KEYS.kind] === valueKinds.gap && isExternalGap(member);
  }

  private async member(context: StepContext, member: ValueMember, required: boolean, known: Known): Promise<void> {
    const key = ref(context.key, member[KEYS.member]);
    const returned = this.answers.peek(key)?.returned;
    if (returned !== undefined) {
      this.answers.markUsed(key);
      return this.returnedBindings.bind(context, member, required, returned);
    }
    switch (member[KEYS.kind]) {
      case valueKinds.identity: return this.identityBindings.identity(context, member, required);
      case valueKinds.fixed_values: return this.fixedBindings.fixed(context, member, required);
      case valueKinds.person: return this.lookupBindings.member(context, member, required, known, false);
      case valueKinds.same_record: return this.sameRecordBindings.sameRecord(context, member, required);
      case valueKinds.option: return this.optionBindings.option(context, member, required);
      case valueKinds.runtime: return this.runtimeBindings.runtimeValue(context, member, required);
      case valueKinds.gap: return this.gapBindings.gap(context, member, required, known);
    }
  }

  async ownList(context: StepContext, place: OwnPlace): Promise<void> {
    const { ref: key, list } = place;
    const source = ownSource(context.operation.id, placeLabel(place, context.operation.path), list);
    const answer = this.answers.answer(key);
    const listed = answer === undefined ? await this.forms.listConditions(source, list) : await this.forms.answeredConditions(source, list);
    if (answer === undefined) { this._readConditions.push({ ref: key, conditions_in: listed, ...(place.key === context.key ? {} : { on_request: true as const }) }); return; }
    this._answeredReads.push({ ref: key, conditions_in: listed });
    if (!selectedSet(answer.set)) formInvalid(key, reasons.own_list_form);
    const stated = answer.set === wholeSet ? [] : await this.compiler.conditions(key, list[KEYS.conditions], list, answer.set.where, context.depth, false, context.key);
    const where = stated.map(({ filter: _filter, ...condition }) => ({ ...condition, applied: appliedModes["after-reading"] }));
    this.graph.addOwn(context.key, { ...place, source, where });
  }

  finishBeforeSets(): Promise<void> { return this.relations.finishBeforeSets(); }

  finishAfterSets(): Promise<void> { return this.relations.finishAfterSets(); }
}
