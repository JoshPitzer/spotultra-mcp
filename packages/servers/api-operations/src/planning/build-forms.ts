import { inputLabel, inputReason, takesEachElement } from "./input-forms.js";
import { type StepContext, ref } from "./step-context.js";
import { type Choice, type FixedSource, KEYS, canonicalJson, compareModes, enumChoicesView, interleave, isArrayMember, isGapResource, isLoaded, shortMember, type ChildList, type IdentitySource, type JsonObject, type JsonValue, type ListCondition, type ListEntry, type Lookup, type ValueMember } from "@spotultra/server-core";
import { listedValues } from "./input-facts.js";
import { branchMembers, branchRequired, setLists } from "./question-shape.js";
import { conditionName, conditionKey, inChildList, fragmentOperators, perRecord, comparisonsCompatible } from "./condition-facts.js";
import { selectionRecordMembers, selectionShortMember } from "./build-facts.js";
import { listLabel, matchNames } from "./identity-inputs.js";
import { answerableStates, questionKinds, states, valueKinds } from "./codes.js";
import { planningConfig } from "./config.js";
import type { InputState, ListChild, MemberForms, PlanInput, PlanningCorpus, PlanRequest, ReadConditions, ProposedBinding, Question } from "./types.js";
import { operatorsFor, takesOperators, valueOperatorsFor } from "./where.js";
import { likelyValues, namesOf, type ValueNames } from "./words.js";
import { childLabel, childRowsByMember, indexRows, isChildRow } from "./catalog.js";
import type { PlanCatalog } from "./build-catalog.js";
import type { PlannedSet, OfferedValues } from "./build-types.js";

const { answers: names, limits, refs, texts } = planningConfig;
const forms_ = planningConfig.refs.condition_forms;
const contentKind: ValueMember["kind"] = valueKinds.person;

export class PlanForms {
  private readonly _lists = new Map<string, JsonObject>();
  private readonly _childRows = new Map<string, ReadonlyMap<string, JsonObject>>();
  private readonly _answered = new Set<string>();

  get childRows(): ReadonlyMap<string, ReadonlyMap<string, JsonObject>> { return this._childRows; }

  constructor(private readonly corpus: Pick<PlanningCorpus, "enumChoices" | "lookupEnabled" | "operation" | "valueSource">, private readonly catalog: Pick<PlanCatalog, "allowedValues" | "childList" | "offerable">, private readonly request: Pick<PlanRequest, "lists">) {}

  clarify(label: string, given: readonly JsonValue[], allowed: readonly JsonValue[], meanings: ValueNames | undefined, reason: "fits_several" | "fits_none", shown: OfferedValues = listedValues(allowed)): JsonObject {
    const likely = likelyValues(given, shown.current, meanings);
    const values = [...likely, ...shown.current.filter((value) => !likely.includes(value))];
    const named = (value: JsonValue): string => { const names = meanings !== undefined && Object.hasOwn(meanings, String(value)) ? meanings[String(value)]! : []; return names.length ? interleave(texts.allowed_named, [String(value), names.join(texts.name_separator)]) : String(value); };
    const offered = (likely.length ? likely : values).slice(0, limits.clarify.max_asked);
    const choices = offered.length > 1 ? offered.slice(0, -1).map(named).join(texts.clarify_choice_joiner) + texts.clarify_last_joiner + named(offered.at(-1)!) : offered.map(named).join("");
    const other = values.length > offered.length ? interleave(texts.clarify_other, [String(values.length)]) : "";
    const kept = meanings === undefined ? [] : Object.entries(meanings).filter(([value]) => allowed.some((candidate) => String(candidate) === value));
    return {
      ...shown.view,
      values,
      ...(kept.length ? { meanings: namesOf(Object.fromEntries(kept)) } : {}),
      clarify: {
        ask_the_person: interleave(texts.clarify_question, [label, choices + other]),
        why: interleave(texts.clarify_reasons[reason], [JSON.stringify(given.length === 1 ? given[0] : given)]),
        ...(likely.length ? { likely } : {}),
        says: texts.clarify_says,
      },
    };
  }

  async offeredValues(source: { readonly enum_ref?: number; readonly values?: readonly JsonValue[] }): Promise<OfferedValues> {
    const enumRef = source[KEYS.enum_ref];
    if (source[KEYS.values] !== undefined || enumRef === undefined) return listedValues(await this.catalog.allowedValues(source));
    const choices = await this.corpus.enumChoices(enumRef);
    return { current: choices.values, view: enumChoicesView(choices) };
  }

  async listConditions(source: IdentitySource, list: ListEntry): Promise<string> {
    const supplier = this.corpus.valueSource(source[KEYS.operation]);
    const key = isLoaded(supplier) && (supplier.document[KEYS.lists] ?? []).length > 1 ? ref(source[KEYS.operation], source[KEYS.records]) : source[KEYS.operation];
    if (this._lists.has(key)) return key;
    const conditions = await this.offeredConditions(list);
    const children = conditions.some(isChildRow);
    const several = list[KEYS.conditions].some((condition) => !perRecord(condition) && valueOperatorsFor(condition[KEYS.compare], true).length > 0);
    const fragments = list[KEYS.conditions].some((condition) => fragmentOperators(condition).length > 0);
    const bounds = list[KEYS.conditions].some((condition) => takesOperators(condition[KEYS.compare]));
    const forms = [...(conditions.length ? [forms_.absent] : []), ...(several ? [forms_.several_values] : []), ...(fragments ? [forms_.fragment] : []), ...(bounds ? [forms_.bounds] : []), ...(children ? [forms_.child_list] : []), ...(conditions.length ? [forms_.expressions] : [])];
    this._childRows.set(key, childRowsByMember(conditions));
    this._lists.set(key, { list: listLabel(source), conditions: indexRows(conditions) as unknown as JsonValue, ...(forms.length ? { forms } : {}) });
    return key;
  }

  async answeredConditions(source: IdentitySource, list: ListEntry): Promise<string> {
    const key = await this.listConditions(source, list);
    this._answered.add(key);
    return key;
  }

  setConditions(key: string): JsonObject {
    return { conditions_in: key, ...(this.request.lists === true ? {} : { [refs.replies.says]: interleave(texts.set_lists_says, [JSON.stringify({ [names.request.lists]: true })]) }) };
  }

  private childListName(child: ChildList): string {
    return this.corpus.operation(child[KEYS.operation])?.name ?? child[KEYS.operation];
  }

  memberLabel(key: string, condition: ListCondition): string {
    const child = condition[KEYS.child];
    return child === undefined ? key : childLabel(key, this.childListName(child));
  }

  referencedLists(questions: readonly Question[], readConditions: readonly ReadConditions[]): Record<string, JsonObject> {
    const used = new Set([...questions.flatMap(setLists), ...readConditions.map((entry) => entry.conditions_in)]);
    return Object.fromEntries([...this._lists].filter(([key]) => used.has(key)));
  }

  shownLists(lists: Readonly<Record<string, JsonObject>>, readConditions: readonly ReadConditions[], expand: readonly ListChild[] | undefined): string[] {
    const shown = new Set([...this._answered, ...readConditions.map((entry) => entry.conditions_in), ...(expand ?? []).map((entry) => entry.list)]);
    return Object.keys(lists).filter((key) => this.request.lists === true || shown.has(key));
  }

  private async offeredCondition(list: ListEntry, condition: ListCondition, child: boolean): Promise<JsonObject> {
    const unary = operatorsFor(condition[KEYS.compare]).filter((word) => word === "absent" || word === "present");
    const several = perRecord(condition) ? [] : [...valueOperatorsFor(condition[KEYS.compare], !child), ...fragmentOperators(condition)];
    const meanings = condition[KEYS.meanings];
    const resource = condition[KEYS.resource];
    return {
      member: conditionKey(list, condition), compare: condition[KEYS.compare],
      ...(takesOperators(condition[KEYS.compare]) ? { operators: [...operatorsFor(condition[KEYS.compare])], or_absent: true } : several.length || unary.length ? { operators: [...several, ...unary] } : {}),
      groups: [...(condition[KEYS.compare] === compareModes.value ? ["all_of"] : []), "$or"],
      ...(condition.comparison === undefined ? {} : { comparison: condition.comparison as unknown as JsonValue }),
      ...(list[KEYS.conditions].some((other) => other !== condition && !isArrayMember(other[KEYS.member].slice(list[KEYS.records].length)) && comparisonsCompatible(condition, other)) ? { field_operand: { field: planningConfig.where.field_path } } : {}),
      ...(condition[KEYS.compare] === compareModes.fixed_values ? { ...(await this.offeredValues(condition)).view, ...(meanings === undefined ? {} : { meanings: namesOf(meanings) }) } : {}),
      ...(condition[KEYS.compare] === compareModes.identity && resource !== undefined && isGapResource(resource) ? { gap: resource[KEYS.gap], ...await this.offeredLookup(list, resource[KEYS.lookup]) } : {}),
    };
  }

  private async offeredLookup(list: ListEntry, lookup: Lookup | undefined): Promise<JsonObject> {
    const match: Record<string, string[]> = {};
    for (const [kind, source] of Object.entries(lookup?.[KEYS.sources] ?? {})) if (await this.corpus.lookupEnabled(source[KEYS.operation])) match[kind] = matchNames(source);
    return lookup === undefined || !Object.keys(match).length ? {} : { lookup: { by: shortMember(list[KEYS.records], lookup[KEYS.by]), match, says: texts.lookup_condition_says } };
  }

  private async offeredConditions(list: ListEntry): Promise<JsonObject[]> {
    const offered: JsonObject[] = [];
    for (const condition of list[KEYS.conditions].filter((entry) => this.catalog.offerable(entry))) {
      const child = condition[KEYS.child];
      if (child === undefined) { offered.push(await this.offeredCondition(list, condition, false)); continue; }
      const inner = this.catalog.childList(child)!;
      offered.push({
        member: conditionKey(list, condition), compare: condition[KEYS.compare], list: this.childListName(child),
        operators: [...operatorsFor(compareModes.child_list), planningConfig.where.syntax.count, ...(child.ordering === undefined ? [] : [planningConfig.where.syntax.latest])],
        conditions: await Promise.all(inner[KEYS.conditions].filter(inChildList).map((entry) => this.offeredCondition(inner, entry, true))),
        count_comparisons: operatorsFor(compareModes.number).filter((word) => !["absent", "present"].includes(word)),
        distinct_by: inner[KEYS.conditions].filter((entry) => entry[KEYS.child] === undefined).filter((entry) => !isArrayMember(entry[KEYS.member].slice(inner[KEYS.records].length))).map((entry) => conditionKey(inner, entry)),
        ...(child.ordering === undefined ? {} : { ordering: child.ordering as unknown as JsonValue }),
        ...(child.coverage === undefined ? {} : { coverage: child.coverage as unknown as JsonValue }),
      });
    }
    return offered;
  }

  validRefs(allInputs: readonly PlanInput[], proposals: readonly ProposedBinding[], questions: readonly Question[], readConditions: readonly ReadConditions[], answeredReads: readonly Pick<ReadConditions, "ref" | "conditions_in">[]): JsonValue {
    const asked = new Map(questions.map((question) => [question.ref, question]));
    const proposed = new Set(proposals.filter((entry) => entry.content === undefined).map((entry) => entry.ref));
    const inputs = allInputs.filter((input) => answerableStates.has(input.state) || proposed.has(input.ref)).map((input) => ({ ref: input.ref, kind: input.kind, state: input.state, ...(asked.has(input.ref) ? { answer_forms: asked.get(input.ref)!.answer_forms } : {}) }));
    const listed = new Set(inputs.map((input) => input.ref));
    const others = questions.filter((question) => !listed.has(question.ref)).map((question) => ({ ref: question.ref, kind: question.kind, answer_forms: question.answer_forms }));
    const instead = proposals.flatMap((entry) => entry.content?.instead ?? []).filter((key) => !listed.has(key)).map((key) => ({ ref: key, kind: contentKind, state: states.supplied_by_step }));
    const read = (entry: Pick<ReadConditions, "ref" | "conditions_in">, state?: InputState) => ({ ref: entry.ref, kind: questionKinds.condition, ...(state === undefined ? {} : { state }), answer_forms: { [planningConfig.answers.modes.set]: { conditions_in: entry.conditions_in } } });
    const reads = [...readConditions.map((entry) => read(entry)), ...answeredReads.map((entry) => read(entry, states.set))];
    return [...inputs, ...others, ...instead, ...reads] as unknown as JsonValue;
  }

  withRecordForm(question: Question, group: readonly PlannedSet[]): Question {
    const set = group.at(-1);
    if (set === undefined) return question;
    const ancestors = group.slice(0, -1);
    const parent = ancestors.at(-1);
    const form = (target: PlannedSet): JsonObject => ({ set: target.ref, members: [...new Set(selectionRecordMembers(target).map((entry) => selectionShortMember(target, entry)))] });
    return { ...question, ask: interleave(texts.person_per_record_ask, [question.ref]), answer_forms: { ...question.answer_forms, from_record: { ...form(set), ...(parent ? { outer: form(parent) } : {}), ...(ancestors.length > 1 ? { ancestors: ancestors.map(form) } : {}) } } };
  }

  choiceQuestion(context: StepContext, choice: Choice, clarify?: JsonObject): Question {
    return {
      ref: ref(context.key, refs.choice_marker + choice[KEYS.at]), kind: questionKinds.choice, ask: interleave(texts.choice_ask, [inputLabel(context, choice[KEYS.at])]), why: inputReason(context),
      answer_forms: { branch: choice[KEYS.branches].map((branch) => ({ ...(branch[KEYS.name] === undefined ? {} : { name: branch[KEYS.name] }), ...(branch[KEYS.value] === undefined ? {} : { value: branch[KEYS.value] }), members: [...branch[KEYS.members]], required: [...branch[KEYS.required]] })), ...(clarify === undefined ? {} : { clarify }) },
    };
  }

  withMemberForms(question: Question, forms: ReadonlyMap<string, MemberForms>, required: ReadonlySet<string>): Question {
    const branches = question.answer_forms.branch;
    if (!Array.isArray(branches)) return question;
    const emitted = new Map<string, string>();
    const entry = (member: string): JsonObject => {
      const { ask, answer_forms } = forms.get(member)!;
      const shown = canonicalJson(answer_forms);
      const earlier = emitted.get(shown);
      if (earlier !== undefined) return { ask, [refs.replies.answer_forms_as]: earlier };
      emitted.set(shown, member);
      return { ask, answer_forms };
    };
    const withForms = (branch: JsonValue): JsonValue => {
      const members = branchMembers(branch).filter((member) => forms.has(member) && (required.has(member) || branchRequired(branch).includes(member)));
      return members.length ? { ...branch as JsonObject, [refs.replies.member_forms]: Object.fromEntries(members.map((member) => [member, entry(member)])) } : branch;
    };
    return { ...question, answer_forms: { ...question.answer_forms, branch: branches.map(withForms) } };
  }

  fixedQuestion(context: StepContext, member: ValueMember, source: FixedSource, shown: OfferedValues, instruction: string | undefined): Question {
    const meanings = member[KEYS.meanings];
    return {
      ref: ref(context.key, member[KEYS.member]), kind: valueKinds.fixed_values, ask: interleave(texts.fixed_ask, [inputLabel(context, member[KEYS.member])]),
      why: inputReason(context),
      answer_forms: { ...shown.view, ...(meanings === undefined ? {} : { meanings: namesOf(meanings) }), ...(takesEachElement(member, source) ? { each_element: true } : {}), ...(instruction === undefined ? {} : { instruction }) },
    };
  }

  requiredGroupQuestion(context: StepContext, key: string, label: string, under: readonly string[]): Question {
    return { ref: key, kind: questionKinds.choice, ask: interleave(texts.required_group_ask, [label]), why: inputReason(context), answer_forms: { one_of: under.map((member) => ref(context.key, member)) } };
  }

  conditionQuestion(conditionRef: string, condition: ListCondition, given: JsonValue, allowed: readonly JsonValue[], reason: "fits_several" | "fits_none", shown: OfferedValues): Question {
    return { ref: conditionRef, kind: questionKinds.condition, ask: interleave(texts.condition_ask, [conditionName(condition)]), why: interleave(texts.clarify_reasons[reason], [JSON.stringify(given)]), answer_forms: this.clarify(conditionName(condition), [given], allowed, condition[KEYS.meanings], reason, shown) };
  }

  relationshipQuestion(key: string, parent: PlannedSet, child: PlannedSet): Question {
    return {
        ref: key, kind: questionKinds.choice,
        ask: interleave(texts.relationship_ask, [parent, child].map((set) => set.source === undefined ? set.source_ref ?? set.ref : interleave(texts.relationship_set, [listLabel(set.source), set.source_ref ?? set.ref]))), why: texts.relationship_why,
        facts: { parent: parent.ref, child: child.ref },
        answer_forms: { value: { pairs: texts.relationship_pairs, all_combinations: texts.relationship_all } },
      };
  }
}
