import { answerToken, checkSameAsTarget, identityAnswer, identityQuestion, lookupQuestion, matchNames, ownSource, selectSpec } from "./identity-inputs.js";
import { checkAccepted, checkValue, inputReason, inputLabel, personQuestion, takesFile, takesFileSet } from "./input-forms.js";
import { ownListRef, ref, type StepContext } from "./step-context.js";
import { KEYS, compareModes, interleave, isArrayMember, isGapResource, isIdentitySource, isLoaded, isObject, isUnder, memberName, shortMember, slotKeyOf, slotKeysWithin, sourcesConfig, takesList, type FixedSource, type IdentitySource, type JsonObject, type JsonValue, type ListEntry, type Lookup, type RuntimeSource, type SameRecordSource, type ValueMember } from "@spotultra/server-core";
import { appliedModes, bindings, roles, states, valueKinds, wholeSet } from "./codes.js";
import { planningConfig } from "./config.js";
import { refuse, formInvalid } from "./request.js";
import { PlanRefusal, type Answer, type Binding, type InputState, type PlanInput, type PlanningCorpus, type ReadConditions, type ProposedBinding, type Question } from "./types.js";
import { blank, fittingValues, mapAllowedValue, sameWritten, type ValueNames } from "./words.js";
import type { PlanCatalog } from "./build-catalog.js";
import type { PlanForms } from "./build-forms.js";
import type { PlanAnswers } from "./build-answers.js";
import type { PlanConditions } from "./build-conditions.js";
import type { PlanGraph } from "./build-graph.js";
import type { PlanSets } from "./build-sets.js";
import { PlanInputRegistry, PlanFeedback } from "./build-state.js";
import { containerOf, leaves, reshaped, baseInput, selectionRecordMembers, selectionShortMember } from "./build-facts.js";
import type { Known, PlannedSet } from "./build-types.js";

const { errors, limits, refs, runtime, texts, words } = planningConfig;
const reasons = errors.reasons;
const contentChoiceKind: ValueMember["kind"] = valueKinds.fixed_values;
const contentKind: ValueMember["kind"] = valueKinds.person;
const answered = { answered: true } as const;

export class PlanInputPlanner {
  private readonly _sameAs: { readonly ref: string; readonly target: string }[] = [];
  private readonly _fromRecord: { readonly ref: string; readonly step: string; readonly set: string; readonly member: string }[] = [];
  private readonly _personQuestions: { readonly ref: string; readonly step: string; readonly question: Question }[] = [];
  private readonly _qualifiers: { readonly ref: string; readonly context: StepContext; readonly member: ValueMember }[] = [];
  private readonly _readConditions: ReadConditions[] = [];
  private readonly _answeredReads: Pick<ReadConditions, "ref" | "conditions_in">[] = [];
  private readonly _handOverContexts: { readonly consumer: string; readonly producer: string; readonly context: readonly { readonly input: string; readonly from_producer: string }[] }[] = [];
  private readonly _producerContexts: { readonly consumer: string; readonly producer: string; readonly context: readonly { readonly input: string; readonly from?: string }[] }[] = [];
  private readonly _proposals: ProposedBinding[] = [];
  private readonly _unanswerable = new Set<string>();
  private readonly _fixedOptions = new Map<string, { readonly view: JsonObject; readonly meanings?: ValueNames; readonly instruction?: string }>();

  get personQuestions(): readonly { readonly ref: string; readonly step: string; readonly question: Question }[] { return this._personQuestions; }
  get readConditions(): readonly ReadConditions[] { return this._readConditions; }
  get answeredReads(): readonly Pick<ReadConditions, "ref" | "conditions_in">[] { return this._answeredReads; }
  get proposals(): readonly ProposedBinding[] { return this._proposals; }
  get unanswerable(): ReadonlySet<string> { return this._unanswerable; }
  get fixedOptions(): ReadonlyMap<string, { readonly view: JsonObject; readonly meanings?: ValueNames; readonly instruction?: string }> { return this._fixedOptions; }

  constructor(private readonly corpus: Pick<PlanningCorpus, "enumChoices" | "lookupEnabled" | "operation" | "valueSource">, private readonly registry: Pick<PlanInputRegistry, "byRef" | "inputs" | "record" | "replace">, private readonly graph: Pick<PlanGraph, "defer" | "earlierProducer" | "feedsContent" | "holder" | "recordGoalContext" | "setOwn" | "steps" | "unfilter">, private readonly sets: Pick<PlanSets, "compatible" | "groupOf" | "identitySources" | "registerIdentity" | "registerListInput" | "resolveSameAs" | "sameAsCandidates" | "select">, private readonly catalog: Pick<PlanCatalog, "allowedValues" | "listOf">, private readonly forms: Pick<PlanForms, "clarify" | "fixedQuestion" | "listConditions" | "offeredValues" | "requiredGroupQuestion">, private readonly answers: Pick<PlanAnswers, "answer" | "choiceStatus" | "credentials" | "dormantChoices" | "elementLists" | "given" | "lookupKind" | "markUsed">, private readonly feedback: Pick<PlanFeedback, "ask" | "block" | "questions" | "removeAt">, private readonly compiler: Pick<PlanConditions, "conditions">) {}

  async members(context: StepContext): Promise<void> {
    if (context.depth > limits.max_depth) throw new PlanRefusal(errors.plan_too_large.code, errors.plan_too_large.message);
    this.answers.credentials.secretInputs(context);
    if (context.goalIndex !== undefined) { this.graph.recordGoalContext(context); this.answers.elementLists(context); }
    const presets = new Map<string, { value: JsonValue; answer?: Answer }>();
    const choices = this.answers.choiceStatus(context, presets);
    const supplier = context.consumer !== undefined;
    const carried = this.content(context, presets);
    this.answers.credentials.sqlTokenSets(context, presets);
    this.answers.credentials.sqlTokenSiblings(context);
    for (const member of context.loaded.document[KEYS.members]) {
      const key = ref(context.key, member[KEYS.member]);
      if (Object.hasOwn(this.answers.given, key)) this.answers.credentials.secretAnswer(context.form, member[KEYS.member], key, this.answers.given[key]!);
      if (carried.has(member[KEYS.member])) continue;
      const choice = choices.get(member[KEYS.member]) ?? "free";
      const required = member[KEYS.required] || choice === "required";
      const bound = context.bound.get(member[KEYS.member]);
      if (supplier && !required && bound === undefined) continue;
      if (choice === "not_chosen") {
        if (this.answers.answer(key) !== undefined) refuse(errors.branch_conflict, [key]);
        if (!supplier) this.registry.record(baseInput(context, member, required, states.not_chosen));
        continue;
      }
      if (choice === "awaiting" && member[KEYS.kind] === contentChoiceKind && Object.hasOwn(this.answers.given, key)) { await this.member(context, member, required, { presets, choices }); continue; }
      if (choice === "awaiting") { this.registry.record(baseInput(context, member, required, states.awaiting_choice)); continue; }
      if (bound !== undefined) { this.registry.record(baseInput(context, member, required, bound.kind === bindings.value ? states.fixed : states.context, { binding: bound })); continue; }
      const preset = presets.get(member[KEYS.member]);
      if (preset !== undefined) {
        if (preset.answer === undefined) { this.registry.record(baseInput(context, member, required, states.fixed, { binding: { kind: bindings.value, value: preset.value } })); continue; }
        this.registry.record(baseInput(context, member, required, states.stated, { binding: { kind: bindings.value, value: preset.value }, ...answered }));
        continue;
      }
      const slot = slotKeyOf(member[KEYS.member], context.form.slot_keys);
      const serverSlot = slot === undefined ? slotKeyOf(member[KEYS.member], context.form.server_keys) : undefined;
      if (slot === undefined && slotKeysWithin(member[KEYS.member], context.form.slot_keys).length === 0) {
        if (this.answers.answer(key) !== undefined) formInvalid(key, reasons.not_answerable);
        if (serverSlot !== undefined || context.form.unsent?.(member[KEYS.member]) === true) { this.registry.record(baseInput(context, member, required, states.fixed)); continue; }
        this.registry.record(baseInput(context, member, required, required ? states.blocked : states.left_out));
        this._unanswerable.add(key);
        if (required) this.feedback.block(key, member[KEYS.kind], texts.blocked_sensitive);
        continue;
      }
      await this.member(context, member, required, { presets, choices });
    }
    this.requiredGroups(context);
  }

  private requiredGroups(context: StepContext): void {
    const marker = sourcesConfig.addresses.array_marker;
    const given = (member: string): boolean => {
      const input = this.registry.byRef.get(ref(context.key, member));
      return input !== undefined && input.state !== states.left_out && input.state !== states.not_chosen && input.state !== states.awaiting_choice;
    };
    const members = context.loaded.document[KEYS.members].map((member) => member[KEYS.member]);
    for (const group of context.form.required_groups ?? []) {
      const under = members.filter((member) => isUnder(member, group.address));
      if (this.registry.inputs.some((input) => input.step === context.key && input.state !== states.left_out && input.state !== states.not_chosen && (isUnder(group.address, input.member) || isUnder(input.member, group.address)))) continue;
      const at = group.address.lastIndexOf(marker);
      const parent = !group.always ? containerOf(group.address) : at < 0 ? undefined : group.address.slice(0, at + marker.length);
      const needed = parent === undefined ? group.always : parent.length > 0 && members.some((member) => member.startsWith(parent) && given(member));
      if (!needed) continue;
      const key = ref(context.key, refs.required_marker + group.address);
      const label = inputLabel(context, group.address);
      if (!under.length) { this.feedback.block(key, contentKind, interleave(texts.blocked_required_group, [label])); continue; }
      this.feedback.ask(this.forms.requiredGroupQuestion(context, key, label, under));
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
      const stated = under.some((member) => Object.hasOwn(this.answers.given, ref(context.key, member[KEYS.member])) || context.bound.has(member[KEYS.member]) || presets.has(member[KEYS.member]));
      const within = (context.loaded.document[KEYS.choices] ?? []).filter((choice) => isUnder(choice[KEYS.at], entry[KEYS.input]) || isUnder(entry[KEYS.input], choice[KEYS.at])).map((choice) => ref(context.key, refs.choice_marker + choice[KEYS.at]));
      if (stated || within.some((choiceRef) => Object.hasOwn(this.answers.given, choiceRef))) continue;
      for (let index = this.feedback.questions.length - 1; index >= 0; index -= 1) if (within.includes(this.feedback.questions[index]!.ref)) this.feedback.removeAt(index);
      for (const member of under) carried.add(member[KEYS.member]);
      const key = ref(context.key, entry[KEYS.input]);
      const input = { ref: key, step: context.key, member: entry[KEYS.input], kind: contentKind, required: under.some((member) => member[KEYS.required]) };
      if (producers.length > 1) {
        this.registry.record({ ...input, state: states.blocked });
        this.feedback.block(key, contentKind, interleave(texts.blocked_hand_over, [producers.join(texts.list_separator)]));
        continue;
      }
      const step = producers[0]!;
      const handOver = entry[KEYS.handed_over_by].find((candidate) => candidate[KEYS.operation] === this.graph.steps.get(step)!.operation)!;
      const returns = handOver[KEYS.returns];
      this.registry.record({ ...input, state: states.supplied_by_step, binding: { kind: bindings.hand_over, step, returns, ...(handOver[KEYS.carries] === undefined ? {} : { carries: handOver[KEYS.carries] }) } });
      this._proposals.push({ ref: key, step, returns, content: { from: this.graph.steps.get(step)!.name, instead: under.map((member) => ref(context.key, member[KEYS.member])) } });
    }
    return carried;
  }

  private async member(context: StepContext, member: ValueMember, required: boolean, known: Known): Promise<void> {
    switch (member[KEYS.kind]) {
      case valueKinds.identity: return this.identity(context, member, required);
      case valueKinds.fixed_values: return this.fixed(context, member, required);
      case valueKinds.person: return this.person(context, member, required, false);
      case valueKinds.same_record: return this.sameRecord(context, member, required);
      case valueKinds.option: return this.option(context, member, required);
      case valueKinds.runtime: return this.runtimeValue(context, member, required);
      case valueKinds.gap: return this.gap(context, member, required, known);
    }
  }

  private async identity(context: StepContext, member: ValueMember, required: boolean): Promise<void> {
    const source = member[KEYS.source] as IdentitySource;
    const key = ref(context.key, member[KEYS.member]);
    this.sets.registerIdentity(key, source);
    if (member[KEYS.many] !== undefined) this.sets.registerListInput(key);
    const answer = this.answers.answer(key);
    if (answer === undefined) {
      const acceptsList = takesList(member);
      const usable = (source[KEYS.handed_over_by] ?? []).filter((entry) => (entry[KEYS.unbound] ?? []).length === 0 && (acceptsList || !isArrayMember(entry[KEYS.returns])));
      const unopened = !required && (context.loaded.document[KEYS.choices] ?? []).some((choice) => this.answers.dormantChoices.has(ref(context.key, choice[KEYS.at])) && isUnder(member[KEYS.member], choice[KEYS.at]));
      const producers = this.graph.feedsContent(context) || unopened ? [] : this.graph.earlierProducer(context, usable.map((entry) => entry[KEYS.operation]));
      if (producers.length === 1) {
        const step = producers[0]!;
        const handOver = usable.find((entry) => entry[KEYS.operation] === this.graph.steps.get(step)!.operation)!;
        this.registry.record(baseInput(context, member, required, states.supplied_by_step, { binding: { kind: bindings.hand_over, step, returns: handOver[KEYS.returns], ...(handOver[KEYS.state] === undefined ? {} : { state: handOver[KEYS.state] }) } }));
        const handOverContext = handOver[KEYS.context];
        if (handOverContext !== undefined) this._handOverContexts.push({ consumer: context.key, producer: step, context: handOverContext });
        this._proposals.push({ ref: key, step, returns: handOver[KEYS.returns], list: source[KEYS.collection], override: { match: matchNames(source), id: shortMember(source[KEYS.records], source[KEYS.identity]) } });
        return;
      }
      if (producers.length > 1) {
        this.registry.record(baseInput(context, member, required, states.blocked));
        this.feedback.block(key, member[KEYS.kind], interleave(texts.blocked_hand_over, [producers.join(texts.list_separator)]));
        return;
      }
      const holder = await this.graph.holder(context, source);
      if (holder !== undefined) {
        this.graph.defer({ ref: key, consumer: context.key, depth: context.depth, kind: member[KEYS.kind], source: holder.source, role: roles.selection, held: holder.step });
        this.sets.select({ ref: key, step: context.key, fills: member[KEYS.many] !== undefined, source: holder.source, list: holder.list });
        this.registry.record(baseInput(context, member, required, states.set, { binding: { kind: bindings.set, step: key, where: [] } }));
        this._proposals.push({ ref: key, step: holder.step, returns: holder.source[KEYS.identity], list: source[KEYS.collection], override: { match: matchNames(source), id: shortMember(source[KEYS.records], source[KEYS.identity]) } });
        return;
      }
      const carried = await this.carriedParent(context, member, source);
      if (carried !== undefined) {
        this.registry.record(baseInput(context, member, required, states.same_record, { binding: { kind: bindings.same_record, anchor: carried.anchor, record_member: carried.record_member } }));
        this.graph.unfilter(carried.anchor, carried.input);
        return;
      }
      if (!required) { this.registry.record(baseInput(context, member, required, states.left_out)); return; }
      this.registry.record(baseInput(context, member, required, states.unresolved));
      const list = this.catalog.listOf(source);
      const enumChoices = await Promise.all((source[KEYS.select_by] ?? []).map((entry) => this.corpus.enumChoices(entry[KEYS.enum_ref])));
      const listed = list !== undefined ? await this.forms.listConditions(source, list) : undefined;
      const candidates = this.sets.sameAsCandidates(key, source);
      this.feedback.ask(identityQuestion(context, member, source, { list, enumChoices, listed, candidates }));
      return;
    }
    const binding = identityAnswer(context, member, source, answer, (source) => this.catalog.listOf(source));
    if (binding.kind === bindings.same_as) {
      this._sameAs.push({ ref: key, target: binding.ref });
      this.registry.record(baseInput(context, member, required, states.same_as, { binding, ...answered }));
      return;
    }
    if (binding.kind === bindings.set) {
      const list = await this.catalog.listOf(source);
      this.graph.defer({ ref: key, consumer: context.key, depth: context.depth, kind: member[KEYS.kind], source, role: roles.selection });
      const where = binding.where === undefined ? [] : await this.compiler.conditions(key, list?.[KEYS.conditions] ?? [], list, binding.where, context.depth, false);
      const chosen: PlannedSet = { ref: key, step: context.key, fills: member[KEYS.many] !== undefined, source, ...(list === undefined ? {} : { list }) };
      this.sets.select(chosen);
      this.registry.record(baseInput(context, member, required, states.set, { binding: { kind: bindings.set, step: key, where }, ...answered }));
      return;
    }
    this.registry.record(baseInput(context, member, required, binding.kind === bindings.each ? states.each : states.stated, { binding, ...answered }));
    if (binding.kind === bindings.each || binding.token === undefined) this.graph.defer({ ref: key, consumer: context.key, depth: context.depth, kind: member[KEYS.kind], source, role: roles.lookup });
  }

  private async carriedParent(context: StepContext, member: ValueMember, source: IdentitySource): Promise<{ readonly anchor: string; readonly input: string; readonly record_member: string } | undefined> {
    for (const other of context.loaded.document[KEYS.members]) {
      const carrier = other[KEYS.source];
      if (other === member || other[KEYS.kind] !== valueKinds.identity || !isIdentitySource(carrier) || other[KEYS.many] !== undefined) continue;
      const anchor = ref(context.key, other[KEYS.member]);
      if (!Object.hasOwn(this.answers.given, anchor)) continue;
      const given = this.answers.given[anchor]!;
      if (given.set === undefined && given.match === undefined && given.id === undefined && given.token === undefined) continue;
      const binding = (carrier[KEYS.context] ?? []).find((entry) => entry[KEYS.from] === member[KEYS.member]);
      if (binding === undefined) continue;
      const supplier = this.corpus.valueSource(carrier[KEYS.operation]);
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

  async ownList(context: StepContext, list: ListEntry): Promise<void> {
    const key = ownListRef(context.key);
    const source = ownSource(context.operation.id, context.operation.path, list);
    const listed = await this.forms.listConditions(source, list);
    const answer = this.answers.answer(key);
    if (answer === undefined) { this._readConditions.push({ ref: key, step: context.key, conditions_in: listed, says: texts.read_conditions_says }); return; }
    this._answeredReads.push({ ref: key, conditions_in: listed });
    if (answer.set === undefined || answer.set !== wholeSet && !("where" in answer.set)) formInvalid(key, reasons.own_list_form);
    const stated = answer.set === wholeSet ? [] : await this.compiler.conditions(key, list[KEYS.conditions], list, answer.set.where, context.depth, false, context.key);
    const where = stated.map(({ filter: _filter, ...condition }) => ({ ...condition, applied: appliedModes["after-reading"] }));
    this.graph.setOwn(context.key, { source, list, where });
  }

  private async fixed(context: StepContext, member: ValueMember, required: boolean): Promise<void> {
    const source = member[KEYS.source] as FixedSource;
    const key = ref(context.key, member[KEYS.member]);
    const answer = this.answers.answer(key);
    const fixedValue = source[KEYS.fixed_value];
    const meanings = member[KEYS.meanings];
    if (fixedValue !== undefined) {
      if (answer !== undefined) formInvalid(key, reasons.not_answerable);
      this.registry.record(baseInput(context, member, required, states.fixed, { binding: { kind: bindings.value, value: fixedValue } }));
      return;
    }
    const allowed = await this.catalog.allowedValues(source);
    const shown = await this.forms.offeredValues(source);
    const instruction = context.form.instruction?.(member[KEYS.member]);
    const question = (): Question => this.forms.fixedQuestion(context, member, source, shown, instruction);
    if (answer !== undefined) {
      if (answer.value === undefined) formInvalid(key, reasons.value_required);
      const given = answer.value;
      const listed = (source[KEYS.applies_to] !== undefined || answer.per_element === true) && Array.isArray(given);
      if (!listed && (Array.isArray(given) || isObject(given))) formInvalid(key, reasons.one_value);
      const items = listed ? leaves(given) : [given];
      const mapped = items.map((item) => mapAllowedValue(item, allowed, meanings));
      const open = items.filter((_, index) => mapped[index] === undefined);
      if (open.length > 0) {
        const reason = open.some((item) => fittingValues(item, allowed, meanings).length > 1) ? "fits_several" : "fits_none";
        this.registry.record(baseInput(context, member, required, states.unresolved));
        this.feedback.ask({ ...question(), why: inputReason(context), answer_forms: { ...this.forms.clarify(inputLabel(context, member[KEYS.member]), open, allowed, meanings, reason, shown), ...(source[KEYS.applies_to] === undefined ? {} : { each_element: true }), ...(instruction === undefined ? {} : { instruction }) } });
        return;
      }
      const value = listed ? reshaped(given, [...mapped as JsonValue[]]) : mapped[0]!;
      const changed = items.some((item, index) => !sameWritten(mapped[index]!, item));
      this.registry.record(baseInput(context, member, required, states.stated, { binding: { kind: bindings.value, value }, ...answered, ...(changed ? { mapped_from: given } : {}) }));
      return;
    }
    if (required && shown.current.length === 1 && source[KEYS.applies_to] === undefined) {
      this.registry.record(baseInput(context, member, required, states.fixed, { binding: { kind: bindings.value, value: shown.current[0]! } }));
      return;
    }
    if (!required) {
      this._fixedOptions.set(key, { view: shown.view, ...(meanings === undefined ? {} : { meanings }), ...(instruction === undefined ? {} : { instruction }) });
      this.registry.record(baseInput(context, member, required, states.left_out));
      return;
    }
    this.registry.record(baseInput(context, member, required, states.unresolved));
    this.feedback.ask(question());
  }

  private person(context: StepContext, member: ValueMember, required: boolean, exact: boolean, ask?: string, remedy?: string): void {
    const key = ref(context.key, member[KEYS.member]);
    const answer = this.answers.answer(key);
    if (answer !== undefined) {
      if (answer.from_record !== undefined) {
        this._fromRecord.push({ ref: key, step: context.key, set: answer.from_record.set, member: answer.from_record.member });
        this.registry.record(baseInput(context, member, required, states.from_record, { binding: { kind: bindings.from_record, set: answer.from_record.set, member: answer.from_record.member }, ...answered }));
        return;
      }
      if (answer.set !== undefined) {
        const named = answer.set;
        if (named === wholeSet || "where" in named || exact || !takesFileSet(context, member)) formInvalid(key, reasons.file_set_not_allowed);
        const chosen = { ref: key, step: context.key, fills: false };
        this.sets.select(chosen);
        this.registry.record(baseInput(context, member, required, states.set, { binding: { kind: bindings.set, step: key, where: [], files: named }, ...answered }));
        return;
      }
      if (answer.files !== undefined) {
        if (exact || !takesFile(context, member)) formInvalid(key, reasons.file_not_allowed);
        this.registry.record(baseInput(context, member, required, states.stated, { binding: { kind: bindings.files, paths: [...answer.files] }, ...answered }));
        return;
      }
      if (answer.file !== undefined) {
        if (exact || !takesFile(context, member)) formInvalid(key, reasons.file_not_allowed);
        this.registry.record(baseInput(context, member, required, states.stated, { binding: { kind: bindings.file, path: answer.file }, ...answered }));
        return;
      }
      if (answer.value === undefined) formInvalid(key, reasons.value_required);
      const stated = answer.per_element === true && Array.isArray(answer.value) ? answer.value.filter((value) => value !== null) : [answer.value];
      checkValue(context, member, key, answer.value, remedy);
      if ((exact || member[KEYS.existing] !== undefined || member[KEYS.accepts] !== undefined) && stated.some(blank)) formInvalid(key, reasons.value_blank);
      checkAccepted(member, key, stated);
      this.registry.record(baseInput(context, member, required, states.stated, { binding: { kind: bindings.value, value: answer.value }, ...answered }));
      return;
    }
    if (member[KEYS.qualifies] !== undefined) this._qualifiers.push({ ref: key, context, member });
    if (!required) { this.registry.record(baseInput(context, member, required, states.left_out)); return; }
    this.registry.record(baseInput(context, member, required, states.unresolved));
    const question = member[KEYS.kind] === valueKinds.gap
      ? { ...personQuestion(context, member), ask: ask ?? interleave(texts.gap_external_ask, [inputLabel(context, member[KEYS.member]), member[KEYS.gap] ?? ""]) }
      : personQuestion(context, member);
    this._personQuestions.push({ ref: key, step: context.key, question });
  }

  private sameRecord(context: StepContext, member: ValueMember, required: boolean): void {
    const source = member[KEYS.source] as SameRecordSource;
    const key = ref(context.key, member[KEYS.member]);
    if (this.answers.answer(key) !== undefined) formInvalid(key, reasons.not_answerable);
    const anchor = this.registry.byRef.get(ref(context.key, source[KEYS.input]));
    const absent = anchor === undefined || anchor.state === states.left_out || anchor.state === states.not_chosen;
    if (absent) {
      const rule = source[KEYS.when_anchor_absent];
      if (typeof rule === "object") { this.registry.record(baseInput(context, member, required, states.fixed, { binding: { kind: bindings.value, value: rule[KEYS.value] } })); return; }
      this.registry.record(baseInput(context, member, required, states.left_out));
      this._unanswerable.add(key);
      return;
    }
    const allowed = source[KEYS.allowed];
    this.registry.record(baseInput(context, member, required, states.same_record, { binding: { kind: bindings.same_record, anchor: anchor.ref, record_member: source[KEYS.record_member], ...(allowed === undefined ? {} : { allowed: allowed[KEYS.enum_ref] }) } }));
  }

  private option(context: StepContext, member: ValueMember, required: boolean): void {
    const key = ref(context.key, member[KEYS.member]);
    const answer = this.answers.answer(key);
    if (answer === undefined && required) { this.person(context, member, required, false); return; }
    if (answer === undefined) { this.registry.record(baseInput(context, member, required, states.left_out)); return; }
    if (answer.value === undefined) formInvalid(key, reasons.value_required);
    checkValue(context, member, key, answer.value);
    this.registry.record(baseInput(context, member, required, states.stated, { binding: { kind: bindings.value, value: answer.value }, ...answered }));
  }

  private runtimeValue(context: StepContext, member: ValueMember, required: boolean): void {
    const source = member[KEYS.source] as RuntimeSource;
    const key = ref(context.key, member[KEYS.member]);
    const answer = this.answers.answer(key);
    const chosen = runtime.client_chosen_handlers.includes(source[KEYS.handled_by]);
    if (chosen && answer !== undefined && answer.token === undefined) { this.person(context, member, required, true); return; }
    if (answer !== undefined) {
      this.registry.record(baseInput(context, member, required, states.stated, { binding: { kind: bindings.token, token: answerToken(key, answer) }, ...answered }));
      return;
    }
    const producedBy = source[KEYS.produced_by];
    const returns = source[KEYS.returns];
    if (producedBy !== undefined && returns !== undefined) {
      const producers = this.graph.earlierProducer(context, [producedBy]);
      if (producers.length === 1) {
        this.registry.record(baseInput(context, member, required, states.supplied_by_step, { binding: { kind: bindings.hand_over, step: producers[0]!, returns, ...(source[KEYS.state] === undefined ? {} : { state: source[KEYS.state] }) } }));
        const producerContext = source[KEYS.context];
        if (producerContext !== undefined) this._producerContexts.push({ consumer: context.key, producer: producers[0]!, context: producerContext });
        return;
      }
    }
    if (runtime.implemented_handlers.includes(source[KEYS.handled_by])) { this.registry.record(baseInput(context, member, required, states.runtime, { binding: { kind: bindings.runtime, handled_by: source[KEYS.handled_by] } })); return; }
    if (chosen) { this.person(context, member, required, true); return; }
    if (!required) { this.registry.record(baseInput(context, member, required, states.left_out)); this._unanswerable.add(key); return; }
    this.registry.record(baseInput(context, member, required, states.blocked));
    this.feedback.block(key, member[KEYS.kind], interleave(texts.blocked_runtime, [source[KEYS.handled_by]]));
  }

  private async lookup(context: StepContext, member: ValueMember, required: boolean, lookup: Lookup, known: Known): Promise<void> {
    const key = ref(context.key, member[KEYS.member]);
    const given = Object.hasOwn(this.answers.given, key) ? this.answers.given[key]! : undefined;
    const named = given?.match !== undefined;
    const by = inputLabel(context, lookup[KEYS.by]);
    const kind = await this.answers.lookupKind(context, lookup[KEYS.by], known);
    if (given !== undefined && !named) {
      const listed = kind !== undefined && Object.hasOwn(lookup[KEYS.sources], String(kind)) ? lookup[KEYS.sources][String(kind)] : undefined;
      const remedy = listed === undefined ? "" : await this.corpus.lookupEnabled(listed[KEYS.operation]) ? interleave(reasons.lookup_name_with_match, [matchNames(listed).join(texts.list_separator)]) : texts.sentence_separator + this.lookupOff(context, member, String(kind));
      this.person(context, member, required, true, undefined, remedy);
      return;
    }
    if (kind === undefined) {
      if (named) formInvalid(key, reasons.lookup_kind_first + by);
      const sibling = context.loaded.document[KEYS.members].find((entry) => entry[KEYS.member] === lookup[KEYS.by]);
      const asked = sibling?.[KEYS.required] === true || ["awaiting", "required"].includes(known.choices.get(lookup[KEYS.by]) ?? "");
      if (required && asked) { this.registry.record(baseInput(context, member, required, states.awaiting_choice)); return; }
      this.person(context, member, required, true);
      return;
    }
    const source = Object.hasOwn(lookup[KEYS.sources], String(kind)) ? lookup[KEYS.sources][String(kind)] : undefined;
    if (source === undefined) {
      if (named) formInvalid(key, interleave(reasons.lookup_no_list, [String(kind), Object.keys(lookup[KEYS.sources]).join(texts.list_separator)]));
      this.person(context, member, required, true);
      return;
    }
    if (!await this.corpus.lookupEnabled(source[KEYS.operation])) {
      if (named) formInvalid(key, this.lookupOff(context, member, String(kind)));
      this.person(context, member, required, true, this.lookupOff(context, member, String(kind)));
      return;
    }
    if (given === undefined) {
      if (!required) { this.registry.record(baseInput(context, member, required, states.left_out)); return; }
      this.registry.record(baseInput(context, member, required, states.unresolved));
      this.feedback.ask(lookupQuestion(context, member, kind, source));
      return;
    }
    this.answers.markUsed(key);
    const spec = selectSpec(key, given, source, (source) => this.catalog.listOf(source));
    this.registry.record(baseInput(context, member, required, states.stated, { binding: { kind: bindings.select, ...spec }, ...answered }));
    this.graph.defer({ ref: key, consumer: context.key, depth: context.depth, kind: member[KEYS.kind], source, role: roles.lookup });
  }

  private lookupOff(context: StepContext, member: ValueMember, kind: string): string {
    const signInName = member[KEYS.sign_in_name];
    const taking = signInName?.[KEYS.for] === kind ? signInName[KEYS.operations] : [];
    const named = taking.map((id) => interleave(texts.operation_named, [id, this.corpus.operation(id)?.name ?? ""])).join(texts.list_separator);
    return taking.length ? interleave(texts.gap_lookup_off_by_name, [inputLabel(context, member[KEYS.member]), kind, named]) : interleave(texts.gap_lookup_off, [inputLabel(context, member[KEYS.member]), kind]);
  }

  private async gap(context: StepContext, member: ValueMember, required: boolean, known: Known): Promise<void> {
    const key = ref(context.key, member[KEYS.member]);
    if ((member[KEYS.gap] ?? "").startsWith(words.external_gap_prefix)) {
      const lookup = member[KEYS.lookup];
      if (lookup !== undefined && !isArrayMember(member[KEYS.member])) return this.lookup(context, member, required, lookup, known);
      this.person(context, member, required, true);
      return;
    }
    if (this.answers.answer(key) !== undefined) formInvalid(key, reasons.not_answerable);
    this.registry.record(baseInput(context, member, required, required ? states.blocked : states.left_out));
    this._unanswerable.add(key);
    if (required) this.feedback.block(key, member[KEYS.kind], interleave(texts.blocked_gap, [member[KEYS.gap] ?? ""]));
  }

  finishBeforeSets(): void {
    this.finishProducerContexts();
    this.finishHandOverContexts();
    this.finishSameAs();
  }

  finishAfterSets(): void {
    this.finishFromRecord();
    this.finishQualifiers();
  }

  private finishHandOverContexts(): void {
    const sections = new Set(Object.keys(sourcesConfig.addresses.request_sections));
    for (const entry of this._handOverContexts) {
      for (const binding of entry.context) {
        const key = ref(entry.consumer, binding[KEYS.input]);
        const consumer = this.registry.byRef.get(key);
        if (consumer === undefined || consumer.state !== states.unresolved && consumer.state !== states.left_out) continue;
        const section = binding[KEYS.from_producer].slice(0, binding[KEYS.from_producer].indexOf(sourcesConfig.addresses.separator));
        const value: Binding = sections.has(section) ? { kind: bindings.context, ref: ref(entry.producer, binding[KEYS.from_producer]) } : { kind: bindings.hand_over, step: entry.producer, returns: binding[KEYS.from_producer] };
        this.registry.replace({ ...consumer, state: value.kind === bindings.context ? states.context : states.supplied_by_step, binding: value });
        for (let index = this.feedback.questions.length - 1; index >= 0; index -= 1) if (this.feedback.questions[index]!.ref === key) this.feedback.removeAt(index);
        for (let index = this._personQuestions.length - 1; index >= 0; index -= 1) if (this._personQuestions[index]!.ref === key) this._personQuestions.splice(index, 1);
      }
    }
  }

  private finishProducerContexts(): void {
    const settled = (input: PlanInput): boolean => input.state !== states.unresolved && input.state !== states.left_out;
    const unask = (key: string): void => {
      for (let index = this.feedback.questions.length - 1; index >= 0; index -= 1) if (this.feedback.questions[index]!.ref === key) this.feedback.removeAt(index);
      for (let index = this._personQuestions.length - 1; index >= 0; index -= 1) if (this._personQuestions[index]!.ref === key) this._personQuestions.splice(index, 1);
    };
    for (const entry of this._producerContexts) {
      for (const binding of entry.context) {
        const from = binding[KEYS.from];
        if (from === undefined) continue;
        const producerRef = ref(entry.producer, binding[KEYS.input]);
        const consumerRef = ref(entry.consumer, from);
        const producer = this.registry.byRef.get(producerRef);
        const consumer = this.registry.byRef.get(consumerRef);
        if (producer === undefined || consumer === undefined) continue;
        if (!settled(producer) && (settled(consumer) || consumer.state === states.unresolved)) {
          this.registry.replace({ ...producer, state: states.context, binding: { kind: bindings.context, ref: consumerRef } });
          unask(producerRef);
        } else if (settled(producer) && consumer.state === states.unresolved) {
          this.registry.replace({ ...consumer, state: states.context, binding: { kind: bindings.context, ref: producerRef } });
          unask(consumerRef);
        }
      }
    }
  }

  private finishSameAs(): void {
    for (const entry of this._sameAs) {
      const target = this.registry.byRef.get(entry.target);
      const source = this.sets.identitySources.get(entry.ref)!;
      if (this.registry.byRef.get(this.sets.resolveSameAs(entry.ref))?.binding?.kind === bindings.same_as) formInvalid(entry.ref, texts.selection_dependency_cycle);
      checkSameAsTarget(entry.ref, target, this.sets.compatible(source, this.sets.identitySources.get(entry.target)), () => this.sets.sameAsCandidates(entry.ref, source));
    }
  }

  private finishFromRecord(): void {
    for (const entry of this._fromRecord) {
      const group = this.sets.groupOf(entry.step);
      const set = group.find((candidate) => candidate.ref === entry.set || candidate.source_ref === entry.set);
      const step = this.graph.steps.get(entry.step);
      const members = set === undefined ? [] : selectionRecordMembers(set);
      const full = set === undefined ? undefined : members.find((candidate) => selectionShortMember(set, candidate) === entry.member);
      if (set === undefined || step?.repeat !== group.at(-1)?.ref || full === undefined) {
        formInvalid(entry.ref, reasons.from_record_target + (set === undefined ? "" : [...new Set(members.map((candidate) => selectionShortMember(set, candidate)))].join(texts.list_separator)));
      }
      const input = this.registry.byRef.get(entry.ref)!;
      this.registry.replace({ ...input, binding: { kind: bindings.from_record, set: entry.set, member: full } });
    }
  }

  private finishQualifiers(): void {
    for (const entry of this._qualifiers) {
      const input = this.registry.byRef.get(entry.ref);
      if (input === undefined || input.state !== states.left_out) continue;
      const supplied = (entry.member[KEYS.qualifies] ?? []).filter((qualified) => {
        const target = this.registry.byRef.get(ref(entry.context.key, qualified));
        return target !== undefined && !([states.left_out, states.not_chosen, states.awaiting_choice, states.blocked] as readonly InputState[]).includes(target.state);
      });
      if (!supplied.length) continue;
      this.registry.replace({ ...input, state: states.unresolved });
      this._personQuestions.push({ ref: entry.ref, step: entry.context.key, question: personQuestion(entry.context, entry.member, interleave(texts.why_qualifies, [supplied.map(memberName).join(texts.list_separator)])) });
    }
  }
}
