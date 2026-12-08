import { answerToken, conditionToken, checkSameAsTarget, conditionSelection, identityAnswer, identityQuestion, listLabel, lookupQuestion, matchNames, ownSource, selectSpec } from "./identity-inputs.js";
import { checkAccepted, checkValue, inputReason, inputLabel, personQuestion, takesFile, takesFileSet } from "./input-forms.js";
import { ownListRef, ref, type StepContext } from "./step-context.js";
import { KEYS, canonicalJson, catalogConfig, compareModes, deprecationView, digestHex, enumChoicesView, interleave, isArrayMember, isChildList, isGapResource, isIdentitySource, isLoaded, isObject, isUnder, memberName, readPath, requestAddress, shortMember, slotKeyOf, slotKeysWithin, sourcesConfig, takesList, type ChildList, type Choice, type FixedSource, type IdentitySource, type JsonObject, type JsonValue, type ListCondition, type ListEntry, type LoadedValueSource, type Lookup, type MatchFilter, type RuntimeSource, type SameRecordSource, type ValueMember } from "@spotultra/server-core";
import { absenceRules, answerableStates, appliedModes, bindings, choiceApplies, choiceRules, effects, ownerships, questionKinds, readerKinds, roles, states, valueKinds, wholeSet } from "./codes.js";
import { planningConfig } from "./config.js";
import { scopeDisagreement } from "./scopes.js";
import { refuse, formInvalid } from "./request.js";
import { PlanRefusal, type Answer, type Binding, type Blocked, type FollowUp, type InputState, type Plan, type PlanInput, type PlanKin, type PlannedOperation, type PlanningCorpus, type PlanningForm, type OwnList, type PlanningOperation, type PlanSet, type PlanRequest, type ReadConditions, type WrittenList, type PlanStep, type ProposedBinding, type Question, type SelectSpec, type SetCondition, type SetRelation, type StepRole, type UnlistedProbe } from "./types.js";
import { countRange, expressionBranches, conditionLeaves, fieldOperand, excludesValues, formsFor, fragmentOperatorsFor, operatorsFor, parseAbsent, parseChild, parseFragment, parseTests, parseValues, takesOperators, valueOperatorsFor } from "./where.js";
import { blank, fittingValues, likelyValues, mapAllowedValue, namesOf, sameWritten, type ValueNames } from "./words.js";
import { CredentialInputs } from "./credential-inputs.js";
import { childLabel, childRowsByMember, expandedRows, indexRows, isChildRow } from "./catalog.js";

const { errors, limits, refs, runtime, texts, words } = planningConfig;
const reasons = errors.reasons;
const forms_ = planningConfig.refs.condition_forms;

type ChoiceStatus = "free" | "required" | "not_chosen" | "awaiting";

interface Known {
  readonly presets: ReadonlyMap<string, { readonly value: JsonValue }>;
  readonly choices: ReadonlyMap<string, ChoiceStatus>;
}

interface Beside {
  readonly consumer?: string;
  readonly list: ListEntry;
  readonly offered: readonly ListCondition[];
  readonly where: Readonly<Record<string, JsonValue>>;
}

const writable: readonly string[] = [valueKinds.person, valueKinds.fixed_values, valueKinds.option];
const contentChoiceKind: ValueMember["kind"] = valueKinds.fixed_values;
const contentKind: ValueMember["kind"] = valueKinds.person;
const answered = { answered: true } as const;

interface MutableStep {
  key: string;
  operation: string;
  name: string;
  effect: PlanStep["effect"];
  role: StepRole;
  serves?: string;
  source?: IdentitySource;
  list?: ListEntry;
  repeat?: string;
  in_kind?: PlanKin[];
  if_unlisted?: UnlistedProbe[];
  own?: OwnList;
  held?: string;
  after: Set<string>;
}

interface PlannedSet {
  readonly source_ref?: string;
  readonly ref: string;
  readonly step: string;
  readonly fills: boolean;
  readonly source?: IdentitySource;
  readonly list?: ListEntry;
}

interface Deferred {
  readonly ref: string;
  readonly consumer: string;
  readonly depth: number;
  readonly kind: ValueMember["kind"];
  readonly source: IdentitySource | ChildList;
  readonly role: StepRole;
  readonly held?: string;
}

export function enclosingAddress(address: string, separator: string): string {
  const end = address.lastIndexOf(separator);
  return end < 0 ? "" : address.slice(0, end + separator.length);
}

function containerOf(address: string): string {
  const enclosing = enclosingAddress(address, sourcesConfig.addresses.member_separator);
  const section = requestAddress(address)?.section;
  return enclosing.length > 0 || section === undefined ? enclosing : section + sourcesConfig.addresses.separator;
}

interface OfferedValues {
  readonly current: readonly JsonValue[];
  readonly view: JsonObject;
}

function listedValues(values: readonly JsonValue[]): OfferedValues {
  return { current: values, view: { values: [...values] } };
}

function elementValue(element: JsonObject, path: string): JsonValue | undefined {
  if (Object.hasOwn(element, path)) return element[path];
  const at = path.indexOf(refs.element_list_marker);
  if (at < 0) return readPath(element, path.split(refs.member_separator)) as JsonValue | undefined;
  const inner = readPath(element, path.slice(0, at).split(refs.member_separator));
  if (!Array.isArray(inner)) return undefined;
  const values = inner.map((entry) => (isObject(entry) ? elementValue(entry, path.slice(at + refs.element_list_marker.length)) : undefined));
  return values.every((value) => value === undefined) ? undefined : values.map((value) => value ?? null);
}

function elementKey(name: string): string {
  return name.split(refs.member_separator)[0]!.split(refs.array_marker)[0]!;
}

function leaves(value: JsonValue): JsonValue[] {
  return Array.isArray(value) ? value.flatMap(leaves) : [value];
}

function reshaped(value: JsonValue, mapped: JsonValue[]): JsonValue {
  return Array.isArray(value) ? value.map((entry) => reshaped(entry, mapped)) : mapped.shift()!;
}

function conditionKey(list: ListEntry, condition: ListCondition): string {
  return condition[KEYS.child]?.[KEYS.operation] ?? shortMember(list[KEYS.records], condition[KEYS.member]);
}

function inChildList(condition: ListCondition): boolean {
  return condition[KEYS.compare] !== compareModes.identity && condition[KEYS.compare] !== compareModes.child_list;
}

function fragmentOperators(condition: ListCondition): readonly string[] {
  return condition[KEYS.basis] === undefined ? fragmentOperatorsFor(condition[KEYS.compare]) : [];
}

function perRecord(condition: ListCondition): boolean {
  const resource = condition[KEYS.resource];
  return resource !== undefined && !isGapResource(resource) && (resource[KEYS.context] ?? []).some((binding) => binding[KEYS.from_member] !== undefined);
}

function arrayOf(list: ListEntry, condition: SetCondition): string | undefined {
  const short = shortMember(list[KEYS.records], condition.member);
  const at = short.indexOf(sourcesConfig.addresses.array_marker);
  return at < 0 ? undefined : short.slice(0, at + sourcesConfig.addresses.array_marker.length);
}

function resourceSteps(condition: SetCondition): string[] {
  return [condition, ...condition.alternatives?.of ?? []].flatMap((entry) => entry.resource_step === undefined ? [] : [entry.resource_step]);
}

function filterText(filter: MatchFilter, source: IdentitySource, match: Readonly<Record<string, JsonValue>> | undefined): string | undefined {
  const pairs = Object.entries(match ?? {});
  if (!pairs.length || pairs.some(([, value]) => typeof value !== "string")) return undefined;
  return pairs.map(([member, value]) => shortMember(source[KEYS.records], member) + filter[KEYS.between] + filter[KEYS.escape].reduce((text, entry) => text.split(entry[KEYS.text]).join(entry[KEYS.as]), value as string) + filter[KEYS.after]).join(filter[KEYS.join]);
}

class Planner {
  private readonly steps = new Map<string, MutableStep>();
  private readonly inputs: PlanInput[] = [];
  private readonly byRef = new Map<string, PlanInput>();
  private readonly questions: Question[] = [];
  private readonly blocked: Blocked[] = [];
  private readonly used = new Set<string>();
  private readonly operations = new Map<string, PlannedOperation>();
  private readonly deferred: Deferred[] = [];
  private readonly sameAs: { readonly ref: string; readonly target: string }[] = [];
  private readonly fromRecord: { readonly ref: string; readonly step: string; readonly set: string; readonly member: string }[] = [];
  private readonly personQuestions: { readonly ref: string; readonly step: string; readonly question: Question }[] = [];
  private readonly qualifiers: { readonly ref: string; readonly context: StepContext; readonly member: ValueMember }[] = [];
  private readonly goalSteps: string[] = [];
  private readonly readConditions: ReadConditions[] = [];
  private readonly answeredReads: Pick<ReadConditions, "ref" | "conditions_in">[] = [];
  private readonly conditionMatches = new Map<string, SelectSpec>();
  private readonly identitySources = new Map<string, IdentitySource>();
  private readonly handOverContexts: { readonly consumer: string; readonly producer: string; readonly context: readonly { readonly input: string; readonly from_producer: string }[] }[] = [];
  private readonly producerContexts: { readonly consumer: string; readonly producer: string; readonly context: readonly { readonly input: string; readonly from?: string }[] }[] = [];
  private readonly selected: PlannedSet[] = [];
  private readonly groups: PlannedSet[][] = [];
  private readonly once: string[] = [];
  private readonly relations = new Map<string, SetRelation>();
  private readonly collections = new Map<string, string[]>();
  private readonly listInputs = new Set<string>();
  private readonly proposals: ProposedBinding[] = [];
  private readonly dormantChoices = new Set<string>();
  private readonly unanswerable = new Set<string>();
  private readonly unfiltered = new Map<string, string[]>();
  private kinUsed = false;
  private readonly lists = new Map<string, JsonObject>();
  private readonly childRows = new Map<string, ReadonlyMap<string, JsonObject>>();
  private readonly fixedOptions = new Map<string, { readonly view: JsonObject; readonly meanings?: ValueNames; readonly instruction?: string }>();

  private readonly credentials: CredentialInputs;
  private readonly given: Record<string, Answer>;
  private readonly writtenLists: WrittenList[] = [];
  private readonly writtenListOf = new Map<string, string>();
  private readonly goalContexts: StepContext[] = [];
  private plannedContexts: readonly StepContext[] = [];

  constructor(private readonly corpus: PlanningCorpus, private readonly request: PlanRequest) {
    this.given = { ...request.answers };
    this.credentials = new CredentialInputs(this.given);
  }

  private answer(key: string): Answer | undefined {
    if (!Object.hasOwn(this.given, key)) return undefined;
    this.used.add(key);
    return this.given[key];
  }

  private record(input: PlanInput): PlanInput {
    this.inputs.push(input);
    this.byRef.set(input.ref, input);
    return input;
  }

  private replace(input: PlanInput): void {
    const index = this.inputs.findIndex((entry) => entry.ref === input.ref);
    if (index >= 0) this.inputs[index] = input;
    this.byRef.set(input.ref, input);
  }

  private block(key: string, reason: string, detail: string): void {
    this.blocked.push({ ref: key, reason, detail });
  }

  private base(context: StepContext, member: ValueMember, required: boolean, state: InputState, extra: Partial<PlanInput> = {}): PlanInput {
    const deprecated = context.form.deprecated?.(member[KEYS.member]);
    return { ref: ref(context.key, member[KEYS.member]), step: context.key, member: member[KEYS.member], kind: member[KEYS.kind], required, state, ...(deprecated === undefined ? {} : { deprecated }), ...extra };
  }

  private async loaded(id: string, named = false): Promise<{ operation: PlanningOperation; loaded: LoadedValueSource; form: PlanningForm } | string> {
    const operation = this.corpus.operation(id);
    const entry = this.corpus.valueSource(id);
    if (operation === undefined) return id;
    if (operation.retired !== undefined) throw new PlanRefusal(catalogConfig.retired.code, operation.retired, { operation: id });
    if (operation.deprecated !== undefined && !named) return operation.deprecated;
    if (!isLoaded(entry)) return entry?.problem ?? id;
    const form = await this.corpus.form(id);
    const disagreement = scopeDisagreement(entry.document[KEYS.choices] ?? [], form);
    if (disagreement !== undefined) return disagreement;
    this.operations.set(id, { id, contract_sha256: operation.contract_sha256, value_source_sha256: entry.sha256 });
    return { operation, loaded: entry, form };
  }

  async build(): Promise<Plan> {
    const layer = this.corpus.layer;
    if (layer.status === sourcesConfig.statuses.unavailable) throw new PlanRefusal(layer.code ?? errors.goal_operation_unplannable.code, layer.reason ?? "");
    const kin = this.corpus.kin;
    if (kin.status === sourcesConfig.statuses.unavailable) throw new PlanRefusal(kin.code ?? errors.goal_operation_unplannable.code, kin.reason ?? "");
    const goal = this.request.goal;
    const contexts: StepContext[] = [];
    for (const [index, id] of goal.operations.entries()) {
      const operation = this.corpus.operation(id);
      if (operation === undefined) refuse(errors.goal_operation_unknown, [id]);
      const found = await this.loaded(id, true);
      if (typeof found === "string") refuse(errors.goal_operation_unplannable, [id, found]);
      const key = refs.goal_prefix + String(index + 1);
      contexts.push({ key, operation: found.operation, loaded: found.loaded, form: found.form, goalIndex: index, bound: new Map(), depth: 0 });
    }
    this.plannedContexts = contexts;
    let previous: string | undefined;
    for (const context of contexts) {
      this.steps.set(context.key, { key: context.key, operation: context.operation.id, name: context.operation.name, effect: context.operation.effect, role: roles.goal, after: new Set(previous === undefined ? [] : [previous]) });
      this.goalSteps.push(context.key);
      previous = context.key;
      const own = context.loaded.document[KEYS.lists] ?? [];
      if (context.operation.effect === effects.read && own.length === 1) await this.attachKin(context.key, context.operation.id, own[0]![KEYS.records]);
      await this.members(context);
      if (context.operation.effect === effects.read && own.length === 1 && own[0]![KEYS.conditions].length > 0) await this.ownList(context, own[0]!);
    }
    while (this.deferred.length) await this.supplier(this.deferred.shift()!);
    this.finishProducerContexts();
    this.finishHandOverContexts();
    this.finishSameAs();
    this.finishSet();
    this.finishFromRecord();
    this.finishQualifiers();
    for (const pending of this.personQuestions) this.questions.push(this.withRecordForm(pending.step, pending.question));
    for (const [index, question] of this.questions.entries()) this.questions[index] = this.writtenListQuestion(question);
    const unknown = Object.keys(this.request.answers).find((key) => !this.used.has(key));
    if (unknown !== undefined) refuse(errors.ref_unknown, [unknown], { valid_refs: this.validRefs() });
    return this.result();
  }

  private validRefs(): JsonValue {
    const asked = new Map(this.questions.map((question) => [question.ref, question]));
    const proposed = new Set(this.proposals.filter((entry) => entry.content === undefined).map((entry) => entry.ref));
    const inputs = this.inputs.filter((input) => answerableStates.has(input.state) || proposed.has(input.ref)).map((input) => ({ ref: input.ref, kind: input.kind, state: input.state, ...(asked.has(input.ref) ? { answer_forms: asked.get(input.ref)!.answer_forms } : {}) }));
    const listed = new Set(inputs.map((input) => input.ref));
    const others = this.questions.filter((question) => !listed.has(question.ref)).map((question) => ({ ref: question.ref, kind: question.kind, answer_forms: question.answer_forms }));
    const instead = this.proposals.flatMap((entry) => entry.content?.instead ?? []).filter((key) => !listed.has(key)).map((key) => ({ ref: key, kind: contentKind, state: states.supplied_by_step }));
    const read = (entry: Pick<ReadConditions, "ref" | "conditions_in">, state?: InputState) => ({ ref: entry.ref, kind: questionKinds.condition, ...(state === undefined ? {} : { state }), answer_forms: { [planningConfig.answers.modes.set]: { conditions_in: entry.conditions_in } } });
    const reads = [...this.readConditions.map((entry) => read(entry)), ...this.answeredReads.map((entry) => read(entry, states.set))];
    return [...inputs, ...others, ...instead, ...reads] as unknown as JsonValue;
  }

  private choiceStatus(context: StepContext, presets: Map<string, { value: JsonValue; answer?: Answer }>): Map<string, ChoiceStatus> {
    const status = new Map<string, ChoiceStatus>();
    const isAnswered = (member: string): boolean => Object.hasOwn(this.given, ref(context.key, member)) || context.bound.has(member);
    const mark = (member: string, value: ChoiceStatus): void => {
      const current = status.get(member);
      if (current === "not_chosen" || current === "awaiting" && value !== "not_chosen") return;
      status.set(member, value);
    };
    const known = (member: string): JsonValue | undefined => {
      const preset = presets.get(member);
      if (preset !== undefined) return preset.value;
      const bound = context.bound.get(member);
      return bound === undefined ? this.given[ref(context.key, member)]?.value : bound.kind === bindings.value ? bound.value : undefined;
    };
    const depth = (choice: Choice): number => {
      const selectedBy = choice[KEYS.selected_by];
      return typeof selectedBy === "object" ? context.form.scopeDepth?.(selectedBy[KEYS.member]) ?? 0 : 0;
    };
    for (const choice of [...context.loaded.document[KEYS.choices] ?? []].sort((left, right) => depth(left) - depth(right))) {
      const choiceRef = ref(context.key, refs.choice_marker + choice[KEYS.at]);
      const all = choice[KEYS.branches].flatMap((branch) => branch[KEYS.members]);
      const selectedBy = choice[KEYS.selected_by];
      const discriminator = typeof selectedBy === "object" ? selectedBy : undefined;
      const scoped = discriminator === undefined ? undefined : context.form.scope?.(discriminator[KEYS.member], known);
      if (scoped?.state === "outside") { for (const member of scoped.outside) mark(member, "not_chosen"); continue; }
      const given = this.answer(choiceRef);
      if (scoped?.state === "undecided") { for (const member of all) mark(member, "awaiting"); continue; }
      const elsewhere = given !== undefined && this.branchIndex(choice, given.branch ?? null) < 0 && (context.loaded.document[KEYS.choices] ?? []).some((other) => other !== choice && other[KEYS.at] === choice[KEYS.at] && this.branchIndex(other, given.branch ?? null) >= 0);
      const branchAnswer = elsewhere ? undefined : given;
      const discriminatorAnswered = discriminator !== undefined && isAnswered(discriminator[KEYS.member]);
      const active = choice[KEYS.applies] === choiceApplies.always || branchAnswer !== undefined || discriminatorAnswered || all.some(isAnswered);
      if (!active) { this.dormantChoices.add(ref(context.key, choice[KEYS.at])); for (const member of all) mark(member, "not_chosen"); continue; }
      const chosen = new Set<number>();
      if (branchAnswer !== undefined) {
        const index = this.branchIndex(choice, branchAnswer.branch ?? null);
        if (index < 0) {
          const kinds = choice[KEYS.branches].map((branch) => branch[KEYS.name] ?? branch[KEYS.value] ?? null);
          const reason = fittingValues(branchAnswer.branch ?? null, kinds).length > 1 ? "fits_several" : "fits_none";
          for (const member of all) mark(member, "awaiting");
          if (discriminator !== undefined) mark(discriminator[KEYS.member], "awaiting");
          this.questions.push({
            ref: choiceRef, kind: questionKinds.choice, ask: interleave(texts.choice_ask, [inputLabel(context, choice[KEYS.at])]), why: inputReason(context),
            answer_forms: { branch: choice[KEYS.branches].map((branch) => ({ ...(branch[KEYS.name] === undefined ? {} : { name: branch[KEYS.name] }), ...(branch[KEYS.value] === undefined ? {} : { value: branch[KEYS.value] }), members: [...branch[KEYS.members]], required: [...branch[KEYS.required]] })), clarify: this.clarify(inputLabel(context, choice[KEYS.at]), [branchAnswer.branch ?? null], kinds, undefined, reason).clarify as JsonObject },
          });
          continue;
        }
        chosen.add(index);
        const value = choice[KEYS.branches][index]![KEYS.value];
        if (discriminator !== undefined && value !== undefined && !discriminatorAnswered) presets.set(discriminator[KEYS.member], { value, answer: branchAnswer });
      }
      if (discriminator !== undefined && discriminatorAnswered && discriminator[KEYS.ownership] === ownerships.person_owned) {
        const given = this.given[ref(context.key, discriminator[KEYS.member])]?.value;
        const values = choice[KEYS.branches].map((branch) => branch[KEYS.value] ?? null);
        const mapped = given === undefined ? undefined : mapAllowedValue(given, values);
        const index = values.findIndex((value) => value === mapped);
        if (index >= 0) chosen.add(index);
      }
      if (discriminator === undefined || discriminator[KEYS.ownership] === ownerships.derived) {
        choice[KEYS.branches].forEach((branch, index) => { if (branch[KEYS.members].some(isAnswered)) chosen.add(index); });
      }
      if (chosen.size > 1 && choice[KEYS.choose] !== choiceRules.at_least_one) refuse(errors.branch_conflict, [choiceRef]);
      if (discriminator !== undefined && discriminator[KEYS.ownership] === ownerships.derived && !discriminatorAnswered && chosen.size === 1 && !presets.has(discriminator[KEYS.member])) {
        const value = choice[KEYS.branches][[...chosen][0]!]![KEYS.value];
        if (value !== undefined) presets.set(discriminator[KEYS.member], { value });
      }
      if (chosen.size === 0) {
        if (choice[KEYS.choose] === choiceRules.at_most_one) { for (const member of all) mark(member, "not_chosen"); continue; }
        for (const member of all) mark(member, "awaiting");
        if (discriminator !== undefined) mark(discriminator[KEYS.member], "awaiting");
        this.questions.push({
          ref: choiceRef, kind: questionKinds.choice, ask: interleave(texts.choice_ask, [inputLabel(context, choice[KEYS.at])]), why: inputReason(context),
          answer_forms: { branch: choice[KEYS.branches].map((branch) => ({ ...(branch[KEYS.name] === undefined ? {} : { name: branch[KEYS.name] }), ...(branch[KEYS.value] === undefined ? {} : { value: branch[KEYS.value] }), members: [...branch[KEYS.members]], required: [...branch[KEYS.required]] })) },
        });
        continue;
      }
      choice[KEYS.branches].forEach((branch, index) => {
        if (chosen.has(index)) { for (const member of branch[KEYS.members]) mark(member, branch[KEYS.required].includes(member) ? "required" : "free"); }
        else for (const member of branch[KEYS.members]) if (!choice[KEYS.branches].some((other, at) => chosen.has(at) && other[KEYS.members].includes(member))) mark(member, "not_chosen");
      });
    }
    return status;
  }

  private branchIndex(choice: Choice, given: JsonValue): number {
    const names = choice[KEYS.branches].map((branch) => branch[KEYS.name] ?? branch[KEYS.value] ?? null);
    const mapped = mapAllowedValue(given, names);
    return mapped === undefined ? -1 : names.findIndex((name) => name === mapped);
  }

  private async members(context: StepContext): Promise<void> {
    if (context.depth > limits.max_depth) throw new PlanRefusal(errors.plan_too_large.code, errors.plan_too_large.message);
    this.credentials.secretInputs(context);
    if (context.goalIndex !== undefined) { this.goalContexts.push(context); this.elementLists(context); }
    const presets = new Map<string, { value: JsonValue; answer?: Answer }>();
    const choices = this.choiceStatus(context, presets);
    const supplier = context.consumer !== undefined;
    const carried = this.content(context, presets);
    this.credentials.sqlTokenSets(context, presets);
    this.credentials.sqlTokenSiblings(context);
    for (const member of context.loaded.document[KEYS.members]) {
      const key = ref(context.key, member[KEYS.member]);
      if (Object.hasOwn(this.given, key)) this.credentials.secretAnswer(context.form, member[KEYS.member], key, this.given[key]!);
      if (carried.has(member[KEYS.member])) continue;
      const choice = choices.get(member[KEYS.member]) ?? "free";
      const required = member[KEYS.required] || choice === "required";
      const bound = context.bound.get(member[KEYS.member]);
      if (supplier && !required && bound === undefined) continue;
      if (choice === "not_chosen") {
        if (this.answer(key) !== undefined) refuse(errors.branch_conflict, [key]);
        if (!supplier) this.record(this.base(context, member, required, states.not_chosen));
        continue;
      }
      if (choice === "awaiting" && member[KEYS.kind] === contentChoiceKind && Object.hasOwn(this.given, key)) { await this.member(context, member, required, { presets, choices }); continue; }
      if (choice === "awaiting") { this.record(this.base(context, member, required, states.awaiting_choice)); continue; }
      if (bound !== undefined) { this.record(this.base(context, member, required, bound.kind === bindings.value ? states.fixed : states.context, { binding: bound })); continue; }
      const preset = presets.get(member[KEYS.member]);
      if (preset !== undefined) {
        if (preset.answer === undefined) { this.record(this.base(context, member, required, states.fixed, { binding: { kind: bindings.value, value: preset.value } })); continue; }
        this.record(this.base(context, member, required, states.stated, { binding: { kind: bindings.value, value: preset.value }, ...answered }));
        continue;
      }
      const slot = slotKeyOf(member[KEYS.member], context.form.slot_keys);
      const serverSlot = slot === undefined ? slotKeyOf(member[KEYS.member], context.form.server_keys) : undefined;
      if (slot === undefined && slotKeysWithin(member[KEYS.member], context.form.slot_keys).length === 0) {
        if (this.answer(key) !== undefined) formInvalid(key, reasons.not_answerable);
        if (serverSlot !== undefined || context.form.unsent?.(member[KEYS.member]) === true) { this.record(this.base(context, member, required, states.fixed)); continue; }
        this.record(this.base(context, member, required, required ? states.blocked : states.left_out));
        this.unanswerable.add(key);
        if (required) this.block(key, member[KEYS.kind], texts.blocked_sensitive);
        continue;
      }
      await this.member(context, member, required, { presets, choices });
    }
    this.requiredGroups(context);
  }

  private elementLists(context: StepContext): void {
    const marker = refs.element_list_marker;
    const written = new Map<string, ValueMember[]>();
    const mixed = new Set<string>();
    for (const member of context.loaded.document[KEYS.members]) {
      const at = member[KEYS.member].indexOf(marker);
      if (at < 0 || requestAddress(member[KEYS.member])?.section !== refs.body_section) continue;
      const list = member[KEYS.member].slice(0, at);
      if (!writable.includes(member[KEYS.kind])) { mixed.add(list); continue; }
      written.set(list, [...written.get(list) ?? [], member]);
    }
    for (const list of mixed) written.delete(list);
    const short = (list: string, member: ValueMember): string => member[KEYS.member].slice(list.length + marker.length);
    for (const [list, members] of written) {
      const key = ref(context.key, list);
      const files = members.filter((member) => takesFile(context, member));
      const answer = Object.hasOwn(this.request.answers, key) ? this.request.answers[key] : undefined;
      if (answer === undefined) {
        this.writtenLists.push({ ref: key, members: members.map((member) => short(list, member)), ...(files.length ? { files: files.map((member) => short(list, member)) } : {}) });
        const leaves = members.map((member) => ref(context.key, member[KEYS.member]));
        this.indexWrittenList(key, leaves);
        this.singleValuesAsElements(leaves);
        continue;
      }
      this.used.add(key);
      if (answer.elements === undefined) formInvalid(key, reasons.elements_not_list + [...written.keys()].join(texts.list_separator));
      const names = members.map((member) => short(list, member));
      const top = new Set([...names, ...names.map(elementKey)]);
      for (const element of answer.elements) if (!Object.keys(element).every((name) => top.has(name))) formInvalid(key, reasons.elements_members + names.join(texts.list_separator));
      for (const member of members) {
        const values = answer.elements.map((element) => elementValue(element, short(list, member)));
        if (values.every((value) => value === undefined)) continue;
        const paths = values.map((value) => isObject(value) && Object.keys(value).length === 1 && typeof value[refs.file_key] === "string" ? value[refs.file_key] as string : undefined);
        const leaf = ref(context.key, member[KEYS.member]);
        if (paths.some((path) => path !== undefined && blank(path))) formInvalid(key, reasons.answer_blank);
        if (paths.some((path) => path !== undefined)) {
          if (!paths.every((path) => path !== undefined) || !files.includes(member)) formInvalid(key, reasons.elements_file + files.map((entry) => short(list, entry)).join(texts.list_separator));
          this.given[leaf] = { files: paths as string[] };
          continue;
        }
        this.given[leaf] = { value: values.map((value) => value ?? null), per_element: true };
      }
    }
    const identities = new Set(context.loaded.document[KEYS.members].filter((member) => member[KEYS.kind] === valueKinds.identity).map((member) => ref(context.key, member[KEYS.member])));
    const unknown = Object.entries(this.request.answers).find(([key, answer]) => answer.elements !== undefined && !identities.has(key) && key.startsWith(context.key + refs.separator) && !this.used.has(key) && !key.slice(context.key.length + refs.separator.length).includes(refs.separator));
    if (unknown !== undefined) formInvalid(unknown[0], reasons.elements_not_list + [...written.keys()].join(texts.list_separator));
  }

  private indexWrittenList(key: string, leaves: readonly string[]): void {
    for (const leaf of leaves) this.writtenListOf.set(leaf, key);
  }

  private singleValuesAsElements(leaves: readonly string[]): void {
    const answered = leaves.flatMap((leaf) => {
      const given = this.given[leaf];
      return given?.value === undefined ? [] : [{ leaf, given, value: given.value }];
    });
    if (answered.some((entry) => Array.isArray(entry.value))) return;
    for (const { leaf, given, value } of answered) if (!isObject(value)) this.given[leaf] = { ...given, value: [value], per_element: true };
  }

  private writtenListQuestion(question: Question): Question {
    const list = this.writtenListOf.get(question.ref);
    return list === undefined ? question : { ...question, answer_forms: { ...question.answer_forms, [planningConfig.answers.answer_forms.written_list]: list } };
  }

  private requiredGroups(context: StepContext): void {
    const marker = sourcesConfig.addresses.array_marker;
    const given = (member: string): boolean => {
      const input = this.byRef.get(ref(context.key, member));
      return input !== undefined && input.state !== states.left_out && input.state !== states.not_chosen && input.state !== states.awaiting_choice;
    };
    const members = context.loaded.document[KEYS.members].map((member) => member[KEYS.member]);
    for (const group of context.form.required_groups ?? []) {
      const under = members.filter((member) => isUnder(member, group.address));
      if (this.inputs.some((input) => input.step === context.key && input.state !== states.left_out && input.state !== states.not_chosen && (isUnder(group.address, input.member) || isUnder(input.member, group.address)))) continue;
      const at = group.address.lastIndexOf(marker);
      const parent = !group.always ? containerOf(group.address) : at < 0 ? undefined : group.address.slice(0, at + marker.length);
      const needed = parent === undefined ? group.always : parent.length > 0 && members.some((member) => member.startsWith(parent) && given(member));
      if (!needed) continue;
      const key = ref(context.key, refs.required_marker + group.address);
      const label = inputLabel(context, group.address);
      if (!under.length) { this.block(key, contentKind, interleave(texts.blocked_required_group, [label])); continue; }
      this.questions.push({ ref: key, kind: questionKinds.choice, ask: interleave(texts.required_group_ask, [label]), why: inputReason(context), answer_forms: { one_of: under.map((member) => ref(context.key, member)) } });
    }
  }

  private content(context: StepContext, presets: ReadonlyMap<string, unknown>): ReadonlySet<string> {
    const carried = new Set<string>();
    if (context.goalIndex === undefined) return carried;
    for (const entry of context.loaded.document[KEYS.content] ?? []) {
      const producers = this.earlierProducer(context, entry[KEYS.handed_over_by].map((handOver) => handOver[KEYS.operation]));
      if (!producers.length) continue;
      if (slotKeyOf(entry[KEYS.input], context.form.slot_keys) === undefined && slotKeysWithin(entry[KEYS.input], context.form.slot_keys).length === 0) continue;
      const under = context.loaded.document[KEYS.members].filter((member) => isUnder(member[KEYS.member], entry[KEYS.input]));
      const stated = under.some((member) => Object.hasOwn(this.given, ref(context.key, member[KEYS.member])) || context.bound.has(member[KEYS.member]) || presets.has(member[KEYS.member]));
      const within = (context.loaded.document[KEYS.choices] ?? []).filter((choice) => isUnder(choice[KEYS.at], entry[KEYS.input]) || isUnder(entry[KEYS.input], choice[KEYS.at])).map((choice) => ref(context.key, refs.choice_marker + choice[KEYS.at]));
      if (stated || within.some((choiceRef) => Object.hasOwn(this.given, choiceRef))) continue;
      for (let index = this.questions.length - 1; index >= 0; index -= 1) if (within.includes(this.questions[index]!.ref)) this.questions.splice(index, 1);
      for (const member of under) carried.add(member[KEYS.member]);
      const key = ref(context.key, entry[KEYS.input]);
      const input = { ref: key, step: context.key, member: entry[KEYS.input], kind: contentKind, required: under.some((member) => member[KEYS.required]) };
      if (producers.length > 1) {
        this.record({ ...input, state: states.blocked });
        this.block(key, contentKind, interleave(texts.blocked_hand_over, [producers.join(texts.list_separator)]));
        continue;
      }
      const step = producers[0]!;
      const handOver = entry[KEYS.handed_over_by].find((candidate) => candidate[KEYS.operation] === this.steps.get(step)!.operation)!;
      const returns = handOver[KEYS.returns];
      this.record({ ...input, state: states.supplied_by_step, binding: { kind: bindings.hand_over, step, returns, ...(handOver[KEYS.carries] === undefined ? {} : { carries: handOver[KEYS.carries] }) } });
      this.proposals.push({ ref: key, step, returns, content: { from: this.steps.get(step)!.name, instead: under.map((member) => ref(context.key, member[KEYS.member])) } });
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

  private feedsContent(context: StepContext): boolean {
    if (context.goalIndex === undefined || context.operation.effect !== effects.read) return false;
    return this.plannedContexts.some((later) => (later.goalIndex ?? 0) > context.goalIndex! && (later.loaded.document[KEYS.content] ?? []).some((entry) => entry[KEYS.handed_over_by].some((handOver) => handOver[KEYS.operation] === context.operation.id)));
  }

  private contentReads(key: string): string {
    const context = this.plannedContexts.find((candidate) => candidate.key === key);
    const reads = [...new Set((context?.loaded.document[KEYS.content] ?? []).flatMap((entry) => entry[KEYS.handed_over_by].map((handOver) => handOver[KEYS.operation])))];
    if (!reads.length) return "";
    return interleave(texts.content_source_hint, [reads.map((id) => interleave(texts.list_label, [this.corpus.operation(id)?.name ?? id, id])).join(texts.list_separator)]);
  }

  private earlierProducer(context: StepContext, operations: readonly string[]): string[] {
    if (context.goalIndex === undefined) return [];
    return this.goalSteps.slice(0, context.goalIndex).filter((key) => operations.includes(this.steps.get(key)!.operation));
  }

  private async holder(context: StepContext, source: IdentitySource): Promise<{ readonly step: string; readonly source: IdentitySource; readonly list: ListEntry } | undefined> {
    for (const entry of source[KEYS.held_by] ?? []) {
      const producers = this.earlierProducer(context, [entry[KEYS.operation]]);
      const heldContext = entry[KEYS.context] ?? [];
      if (producers.length !== 1 || !heldContext.length) continue;
      const step = producers[0]!;
      if (this.steps.get(step)!.effect !== effects.read || this.inputs.some((input) => input.step === step && input.binding?.kind === bindings.hand_over && input.binding.state !== undefined)) continue;
      const shared = heldContext.every((binding) => {
        const producer = this.byRef.get(ref(step, binding[KEYS.from_producer]))?.binding;
        return this.given[ref(context.key, binding[KEYS.input])]?.same_as === ref(step, binding[KEYS.from_producer]) && producer?.kind === bindings.set;
      });
      if (!shared) continue;
      const found = await this.loaded(entry[KEYS.operation]);
      if (typeof found === "string") continue;
      const lists = found.loaded.document[KEYS.lists] ?? [];
      const list = lists.length === 1 && lists[0]![KEYS.records] === entry[KEYS.records] ? lists[0] : undefined;
      if (list === undefined) continue;
      const held: IdentitySource = {
        [KEYS.operation]: entry[KEYS.operation], [KEYS.collection]: found.operation.path, [KEYS.scope]: list[KEYS.scope], [KEYS.records]: entry[KEYS.records], [KEYS.identity]: entry[KEYS.identity],
        [KEYS.name]: entry[KEYS.name] ?? null, [KEYS.match_on]: list[KEYS.match_on] ?? [], [KEYS.paging]: list[KEYS.paging],
        [KEYS.context]: heldContext.map((binding) => ({ [KEYS.input]: binding[KEYS.from_producer], [KEYS.from]: binding[KEYS.input] })),
      };
      return { step, source: held, list };
    }
    return undefined;
  }

  private async carriedParent(context: StepContext, member: ValueMember, source: IdentitySource): Promise<{ readonly anchor: string; readonly input: string; readonly record_member: string } | undefined> {
    for (const other of context.loaded.document[KEYS.members]) {
      const carrier = other[KEYS.source];
      if (other === member || other[KEYS.kind] !== valueKinds.identity || !isIdentitySource(carrier) || other[KEYS.many] !== undefined) continue;
      const anchor = ref(context.key, other[KEYS.member]);
      if (!Object.hasOwn(this.given, anchor)) continue;
      const given = this.given[anchor]!;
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

  private async identity(context: StepContext, member: ValueMember, required: boolean): Promise<void> {
    const source = member[KEYS.source] as IdentitySource;
    const key = ref(context.key, member[KEYS.member]);
    this.identitySources.set(key, source);
    if (member[KEYS.many] !== undefined) this.listInputs.add(key);
    const answer = this.answer(key);
    if (answer === undefined) {
      const acceptsList = takesList(member);
      const usable = (source[KEYS.handed_over_by] ?? []).filter((entry) => (entry[KEYS.unbound] ?? []).length === 0 && (acceptsList || !isArrayMember(entry[KEYS.returns])));
      const unopened = !required && (context.loaded.document[KEYS.choices] ?? []).some((choice) => this.dormantChoices.has(ref(context.key, choice[KEYS.at])) && isUnder(member[KEYS.member], choice[KEYS.at]));
      const producers = this.feedsContent(context) || unopened ? [] : this.earlierProducer(context, usable.map((entry) => entry[KEYS.operation]));
      if (producers.length === 1) {
        const step = producers[0]!;
        const handOver = usable.find((entry) => entry[KEYS.operation] === this.steps.get(step)!.operation)!;
        this.record(this.base(context, member, required, states.supplied_by_step, { binding: { kind: bindings.hand_over, step, returns: handOver[KEYS.returns], ...(handOver[KEYS.state] === undefined ? {} : { state: handOver[KEYS.state] }) } }));
        const handOverContext = handOver[KEYS.context];
        if (handOverContext !== undefined) this.handOverContexts.push({ consumer: context.key, producer: step, context: handOverContext });
        this.proposals.push({ ref: key, step, returns: handOver[KEYS.returns], list: source[KEYS.collection], override: { match: matchNames(source), id: shortMember(source[KEYS.records], source[KEYS.identity]) } });
        return;
      }
      if (producers.length > 1) {
        this.record(this.base(context, member, required, states.blocked));
        this.block(key, member[KEYS.kind], interleave(texts.blocked_hand_over, [producers.join(texts.list_separator)]));
        return;
      }
      const holder = await this.holder(context, source);
      if (holder !== undefined) {
        this.deferred.push({ ref: key, consumer: context.key, depth: context.depth, kind: member[KEYS.kind], source: holder.source, role: roles.selection, held: holder.step });
        this.selected.push({ ref: key, step: context.key, fills: member[KEYS.many] !== undefined, source: holder.source, list: holder.list });
        this.record(this.base(context, member, required, states.set, { binding: { kind: bindings.set, step: key, where: [] } }));
        this.proposals.push({ ref: key, step: holder.step, returns: holder.source[KEYS.identity], list: source[KEYS.collection], override: { match: matchNames(source), id: shortMember(source[KEYS.records], source[KEYS.identity]) } });
        return;
      }
      const carried = await this.carriedParent(context, member, source);
      if (carried !== undefined) {
        this.record(this.base(context, member, required, states.same_record, { binding: { kind: bindings.same_record, anchor: carried.anchor, record_member: carried.record_member } }));
        this.unfiltered.set(carried.anchor, [...this.unfiltered.get(carried.anchor) ?? [], carried.input]);
        return;
      }
      if (!required) { this.record(this.base(context, member, required, states.left_out)); return; }
      this.record(this.base(context, member, required, states.unresolved));
      const list = this.listOf(source);
      const enumChoices = await Promise.all((source[KEYS.select_by] ?? []).map((entry) => this.corpus.enumChoices(entry[KEYS.enum_ref])));
      const listed = list !== undefined ? await this.listConditions(source, list) : undefined;
      const candidates = this.sameAsCandidates(key, source);
      this.questions.push(identityQuestion(context, member, source, { list, enumChoices, listed, candidates }));
      return;
    }
    const binding = identityAnswer(context, member, source, answer, (source) => this.listOf(source));
    if (binding.kind === bindings.same_as) {
      this.sameAs.push({ ref: key, target: binding.ref });
      this.record(this.base(context, member, required, states.same_as, { binding, ...answered }));
      return;
    }
    if (binding.kind === bindings.set) {
      const list = await this.listOf(source);
      this.deferred.push({ ref: key, consumer: context.key, depth: context.depth, kind: member[KEYS.kind], source, role: roles.selection });
      const where = binding.where === undefined ? [] : await this.conditions(key, list?.[KEYS.conditions] ?? [], list, binding.where, context.depth, false);
      const chosen: PlannedSet = { ref: key, step: context.key, fills: member[KEYS.many] !== undefined, source, ...(list === undefined ? {} : { list }) };
      this.selected.push(chosen);
      this.record(this.base(context, member, required, states.set, { binding: { kind: bindings.set, step: key, where }, ...answered }));
      return;
    }
    this.record(this.base(context, member, required, binding.kind === bindings.each ? states.each : states.stated, { binding, ...answered }));
    if (binding.kind === bindings.each || binding.token === undefined) this.deferred.push({ ref: key, consumer: context.key, depth: context.depth, kind: member[KEYS.kind], source, role: roles.lookup });
  }

  private async ownList(context: StepContext, list: ListEntry): Promise<void> {
    const key = ownListRef(context.key);
    const source = ownSource(context.operation.id, context.operation.path, list);
    const listed = await this.listConditions(source, list);
    const answer = this.answer(key);
    if (answer === undefined) { this.readConditions.push({ ref: key, step: context.key, conditions_in: listed, says: texts.read_conditions_says }); return; }
    this.answeredReads.push({ ref: key, conditions_in: listed });
    if (answer.set === undefined || answer.set !== wholeSet && !("where" in answer.set)) formInvalid(key, reasons.own_list_form);
    const stated = answer.set === wholeSet ? [] : await this.conditions(key, list[KEYS.conditions], list, answer.set.where, context.depth, false, context.key);
    const where = stated.map(({ filter: _filter, ...condition }) => ({ ...condition, applied: appliedModes["after-reading"] }));
    this.steps.get(context.key)!.own = { source, list, where };
  }

  private clarify(label: string, given: readonly JsonValue[], allowed: readonly JsonValue[], meanings: ValueNames | undefined, reason: "fits_several" | "fits_none", shown: OfferedValues = listedValues(allowed)): JsonObject {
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

  private listOf(source: IdentitySource): ListEntry | undefined {
    const entry = this.corpus.valueSource(source[KEYS.operation]);
    const list = isLoaded(entry) ? entry.document[KEYS.lists]?.find((list) => list[KEYS.records] === source[KEYS.records]) : undefined;
    return list === undefined ? undefined : list;
  }

  private async offeredValues(source: { readonly enum_ref?: number; readonly values?: readonly JsonValue[] }): Promise<OfferedValues> {
    const enumRef = source[KEYS.enum_ref];
    if (source[KEYS.values] !== undefined || enumRef === undefined) return listedValues(await this.allowedValues(source));
    const choices = await this.corpus.enumChoices(enumRef);
    return { current: choices.values, view: enumChoicesView(choices) };
  }

  private async allowedValues(source: { readonly enum_ref?: number; readonly values?: readonly JsonValue[] }): Promise<readonly JsonValue[]> {
    const values = source[KEYS.values];
    if (values !== undefined) return values;
    const enumRef = source[KEYS.enum_ref];
    if (enumRef !== undefined) return this.corpus.enumValues(enumRef);
    return [];
  }

  private async conditions(setRef: string, offered: readonly ListCondition[], list: ListEntry | undefined, where: Readonly<Record<string, JsonValue>>, depth: number, child: boolean, consumer?: string): Promise<SetCondition[]> {
    if (depth > limits.max_depth) formInvalid(setRef, reasons.where_expression);
    const available = new Map(offered.map((condition) => [conditionKey(list!, condition), condition]));
    const result: SetCondition[] = [];
    for (const [name, raw] of Object.entries(where)) {
      if (name === "$or") {
        if (available.has(name) && !Array.isArray(raw)) formInvalid(setRef, reasons.where_expression);
        if (!Array.isArray(raw) || raw.length < planningConfig.where.groups.minimum) formInvalid(setRef, reasons.where_group);
        const branches: SetCondition[][] = [];
        for (const [index, branch] of raw.entries()) {
          if (!isObject(branch) || Object.keys(branch).length === 0) formInvalid(setRef, reasons.where_group);
          branches.push(await this.conditions(ref(setRef, name + String(index)), offered, list, branch as Readonly<Record<string, JsonValue>>, depth + 1, child, consumer ?? setRef));
        }
        result.push({ member: list![KEYS.records], compare: compareModes.value, applied: appliedModes["after-reading"], ref: ref(setRef, name), branches });
        continue;
      }
      if (name === planningConfig.where.groups.coalesce) {
        result.push(await this.coalesced(setRef, offered, list!, raw, depth, child, consumer));
        continue;
      }
      const condition = available.get(name) ?? offered.find((entry) => entry[KEYS.member] === name);
      if (condition === undefined) formInvalid(setRef, reasons.where_members + [...available].filter(([, entry]) => this.offerable(entry)).map(([key, entry]) => this.memberLabel(key, entry)).join(texts.list_separator));
      const conditionRef = ref(setRef, refs.where_marker + name);
      result.push(await this.condition(setRef, conditionRef, condition, raw, depth, child, false, { list: list!, offered, where, ...(consumer === undefined ? {} : { consumer }) }));
    }
    if (expressionBranches(result) > limits.max_condition_branches) formInvalid(setRef, reasons.where_expression);
    for (const excluded of result.filter((entry) => excludesValues(entry.alternatives?.operator))) {
      const array = arrayOf(list!, excluded);
      const beside = array === undefined ? [] : result.filter((other) => other !== excluded && other.child === undefined && arrayOf(list!, other) === array);
      if (beside.length) formInvalid(excluded.ref, reasons.where_array_excluded + [excluded, ...beside].map((entry) => shortMember(list![KEYS.records], entry.member)).join(texts.list_separator));
    }
    return result;
  }

  private async lookupSource(conditionRef: string, lookup: Lookup, beside: Beside): Promise<IdentitySource> {
    const type = beside.offered.find((entry) => entry[KEYS.member] === lookup[KEYS.by]);
    const name = type === undefined ? shortMember(beside.list[KEYS.records], lookup[KEYS.by]) : conditionKey(beside.list, type);
    const kinds = Object.keys(lookup[KEYS.sources]).join(texts.list_separator);
    const stated = Object.hasOwn(beside.where, name) ? beside.where[name]! : undefined;
    const kind = type === undefined || stated === undefined || isObject(stated) || Array.isArray(stated) ? undefined : mapAllowedValue(stated, await this.allowedValues(type), type[KEYS.meanings]);
    if (kind === undefined) formInvalid(conditionRef, interleave(reasons.lookup_condition_kind, [name, kinds]));
    const source = Object.hasOwn(lookup[KEYS.sources], String(kind)) ? lookup[KEYS.sources][String(kind)] : undefined;
    if (source === undefined) formInvalid(conditionRef, interleave(reasons.lookup_no_list, [String(kind), kinds]));
    if (!await this.corpus.lookupEnabled(source[KEYS.operation])) formInvalid(conditionRef, interleave(reasons.lookup_not_enabled, [String(kind)]));
    return source;
  }

  private async condition(setRef: string, conditionRef: string, condition: ListCondition, raw: JsonValue, depth: number, child: boolean, element: boolean, beside: Beside): Promise<SetCondition> {
    const sent = { member: condition[KEYS.member], compare: condition[KEYS.compare], applied: condition[KEYS.applied], ref: conditionRef, ...(condition[KEYS.filter] === undefined ? {} : { filter: condition[KEYS.filter] }) };
    const read = { member: condition[KEYS.member], compare: condition[KEYS.compare], applied: appliedModes["after-reading"], ref: conditionRef };
    const base = { ...(element ? read : sent), ...(condition.comparison === undefined ? {} : { comparison: condition.comparison }) };
    const childList = condition[KEYS.child];
    if (childList !== undefined) return this.childCondition(beside.consumer ?? setRef, conditionRef, base, childList, raw, depth);
    const override = this.answer(conditionRef);
    if (override?.token !== undefined) {
      return { ...base, ...conditionToken(conditionRef, override, condition, perRecord(condition)) };
    }
    const given = override?.value ?? raw;
    if (depth > limits.max_depth) formInvalid(conditionRef, reasons.where_expression);
    if (isObject(given) && (Object.hasOwn(given, "all_of") || Object.hasOwn(given, "$or"))) {
      const operator = Object.hasOwn(given, "all_of") ? "all_of" : "$or";
      const branches = given[operator];
      if (operator === "all_of" && condition[KEYS.compare] !== compareModes.value || Object.keys(given).length !== 1 || !Array.isArray(branches) || branches.length < planningConfig.where.groups.minimum) formInvalid(conditionRef, reasons.where_group);
      const of: SetCondition[] = [];
      for (const [index, branch] of (branches as readonly JsonValue[]).entries()) of.push(await this.condition(setRef, ref(conditionRef, refs.element_marker + String(index)), condition, branch, depth + 1, child, false, beside));
      return { ...read, group: { operator, of } };
    }
    if (takesOperators(condition[KEYS.compare])) {
      const parsed = parseTests(given, conditionRef, condition[KEYS.compare]);
      const tests = parsed.tests?.map((test) => {
        const field = fieldOperand(test.operand);
        if (field === undefined) return test;
        const other = this.scalarField(beside.list, beside.offered, field, conditionRef);
        if (!this.compatibleComparison(condition, other)) formInvalid(conditionRef, reasons.where_expression);
        return { ...test, operand: { field: other[KEYS.member] } };
      });
      return { ...base, ...parsed, ...(tests === undefined ? {} : { tests }) };
    }
    const absent = parseAbsent(given, conditionRef, condition[KEYS.compare]);
    if (absent !== undefined) {
      if (element) formInvalid(conditionRef, reasons.where_absent);
      return { ...read, ...absent };
    }
    const several = parseValues(given, conditionRef, condition[KEYS.compare]);
    if (several !== undefined) {
      if (element) formInvalid(conditionRef, reasons.where_values + valueOperatorsFor(condition[KEYS.compare], !child).join(texts.list_separator));
      if (child && excludesValues(several.operator)) formInvalid(conditionRef, reasons.where_child_excluded);
      if (perRecord(condition)) formInvalid(conditionRef, reasons.where_per_record);
      const of: SetCondition[] = [];
      for (const [index, value] of several.values.entries()) of.push(await this.condition(setRef, ref(conditionRef, refs.element_marker + String(index)), condition, value, depth, child, true, beside));
      return { ...read, alternatives: { operator: several.operator, of } };
    }
    const fragment = fragmentOperators(condition).length ? parseFragment(given, conditionRef, condition[KEYS.compare]) : undefined;
    if (fragment !== undefined) {
      return { ...base, ...fragment };
    }
    if (isObject(given) && fragmentOperatorsFor(condition[KEYS.compare]).length) formInvalid(conditionRef, reasons.where_whole);
    if (isObject(given) && condition[KEYS.compare] !== compareModes.identity) formInvalid(conditionRef, reasons.where_value + formsFor(condition[KEYS.compare]).join(texts.list_separator));
    if (condition[KEYS.compare] === compareModes.fixed_values) {
      const allowed = await this.allowedValues(condition);
      const shown = await this.offeredValues(condition);
      const mapped = mapAllowedValue(given, allowed, condition[KEYS.meanings]);
      if (mapped === undefined) {
        const reason = fittingValues(given, allowed, condition[KEYS.meanings]).length > 1 ? "fits_several" : "fits_none";
        this.questions.push({ ref: conditionRef, kind: questionKinds.condition, ask: interleave(texts.condition_ask, [name(condition)]), why: interleave(texts.clarify_reasons[reason], [JSON.stringify(given)]), answer_forms: this.clarify(name(condition), [given], allowed, condition[KEYS.meanings], reason, shown) });
        return base;
      }
      return { ...base, value: mapped, ...(sameWritten(mapped, given) ? {} : { mapped_from: given }) };
    }
    if (condition[KEYS.compare] === compareModes.value) {
      if (blank(given)) formInvalid(conditionRef, reasons.where_blank);
      return { ...base, value: given };
    }
    const listed = condition[KEYS.resource];
    const lookup = listed !== undefined && isGapResource(listed) ? listed[KEYS.lookup] : undefined;
    const resource = lookup !== undefined && isObject(given) ? await this.lookupSource(conditionRef, lookup, beside) : listed;
    if (resource === undefined || isGapResource(resource)) {
      const gap = resource?.[KEYS.gap] ?? "";
      if (!gap.startsWith(words.external_gap_prefix) || typeof given !== "string") {
        this.block(conditionRef, condition[KEYS.compare], interleave(texts.blocked_resource_gap, [gap]));
        return base;
      }
      if (blank(given)) formInvalid(conditionRef, reasons.where_blank);
      return { ...base, value: given };
    }
    if (typeof given === "string") {
      if (blank(given)) formInvalid(conditionRef, reasons.where_blank);
      return { ...base, value: given };
    }
    const spec = conditionSelection(conditionRef, given, resource, condition, (source) => this.listOf(source));
    this.conditionMatches.set(conditionRef, spec);
    this.deferred.push({ ref: conditionRef, consumer: beside.consumer ?? setRef, depth: depth + 1, kind: valueKinds.identity, source: resource, role: roles.condition });
    return { ...base, resource_step: spec.step, match: Object.fromEntries(Object.entries(spec.match ?? {}).map(([member, value]) => [shortMember(resource[KEYS.records], member), value])) };
  }

  private offerable(condition: ListCondition): boolean {
    const child = condition[KEYS.child];
    return child === undefined || this.childList(child) !== undefined;
  }

  private childList(child: ChildList): ListEntry | undefined {
    const entry = this.corpus.valueSource(child[KEYS.operation]);
    const list = isLoaded(entry) ? entry.document[KEYS.lists]?.find((list) => list[KEYS.records] === child[KEYS.records]) : undefined;
    return list === undefined ? undefined : list;
  }

  private async childCondition(setRef: string, conditionRef: string, base: SetCondition, child: ChildList, raw: JsonValue, depth: number): Promise<SetCondition> {
    const list = this.childList(child);
    if (list === undefined) {
      this.block(conditionRef, base.compare, interleave(texts.blocked_child_list, [child[KEYS.operation]]));
      return base;
    }
    if (!child[KEYS.context].some((binding) => binding[KEYS.from_member] !== undefined)) {
      this.block(conditionRef, base.compare, interleave(texts.blocked_child_unbound, [child[KEYS.operation]]));
      return base;
    }
    const offered = list[KEYS.conditions].filter(inChildList);
    let inner: { none: boolean; where: Readonly<Record<string, JsonValue>> };
    let count: SetCondition | undefined;
    let distinct: string | undefined;
    let distinctCompare: ListCondition["compare"] | undefined;
    let latest: ChildList["ordering"];
    let latestTieCompare: ListCondition["compare"] | undefined;
    if (isObject(raw) && (Object.hasOwn(raw, planningConfig.where.syntax.count) || Object.hasOwn(raw, planningConfig.where.syntax.latest))) {
      if (Object.keys(raw).length !== 1) formInvalid(conditionRef, reasons.where_count);
      const spec = raw.count_where ?? raw.latest_where;
      if (!isObject(spec) || !isObject(spec.where)) formInvalid(conditionRef, reasons.where_count);
      inner = { none: false, where: spec.where as Readonly<Record<string, JsonValue>> };
      if (Object.hasOwn(raw, planningConfig.where.syntax.count)) {
        if (Object.keys(spec).some((key) => ![planningConfig.where.syntax.where, planningConfig.where.syntax.threshold, planningConfig.where.syntax.distinct].includes(key)) || !isObject(spec.count)) formInvalid(conditionRef, reasons.where_count);
        const parsed = parseTests(spec.count as JsonValue, conditionRef, compareModes.number);
        if (parsed.or_absent || parsed.tests?.some((test) => typeof test.operand !== "number" || !Number.isInteger(test.operand) || test.operand < 0)) formInvalid(conditionRef, reasons.where_count);
        count = { ...base, compare: compareModes.number, ...parsed };
        if (countRange(count, 0, Number.POSITIVE_INFINITY) === false) formInvalid(conditionRef, reasons.where_interval);
        if (spec.distinct_by !== undefined) {
          if (typeof spec.distinct_by !== "string") formInvalid(conditionRef, reasons.where_count);
          const field = this.scalarField(list, list[KEYS.conditions], spec.distinct_by as string, conditionRef);
          distinct = field[KEYS.member];
          distinctCompare = field[KEYS.compare];
        }
      } else {
        latest = child.ordering;
        if (Object.keys(spec).length !== 1 || Object.keys(inner.where).length === 0 || latest === undefined || !latest.basis) formInvalid(conditionRef, reasons.where_latest);
        const order = this.scalarField(list, offered, latest!.member, conditionRef);
        if (order[KEYS.compare] !== compareModes.date) formInvalid(conditionRef, reasons.where_latest);
        if (latest!.tie_breaker !== undefined) {
          const tie = this.scalarField(list, list[KEYS.conditions], latest!.tie_breaker!, conditionRef);
          latestTieCompare = tie[KEYS.compare];
          if (latest!.tie_direction !== "ascending" && latest!.tie_direction !== "descending") formInvalid(conditionRef, reasons.where_latest);
        } else if (latest!.tie_direction !== undefined) formInvalid(conditionRef, reasons.where_latest);
      }
    } else inner = parseChild(raw, conditionRef, base.compare, offered.map((condition) => conditionKey(list, condition)));
    const where = await this.conditions(conditionRef, offered, list, inner.where, depth + 1, true);
    this.deferred.push({ ref: conditionRef, consumer: setRef, depth: depth + 1, kind: valueKinds.identity, source: child, role: roles.child_list });
    return { ...base, child: { step: conditionRef, operation: child[KEYS.operation], records: child[KEYS.records], where, ...(inner.none ? { none: true as const } : {}), ...(count === undefined ? {} : { count }), ...(distinct === undefined ? {} : { distinct_by: distinct, distinct_compare: distinctCompare! }), ...(latest === undefined ? {} : { latest }), ...(latestTieCompare === undefined ? {} : { latest_tie_compare: latestTieCompare }), ...(child.coverage === undefined ? {} : { coverage: child.coverage }) } };
  }

  private scalarField(list: ListEntry, offered: readonly ListCondition[], path: string, conditionRef: string): ListCondition {
    const field = offered.find((entry) => conditionKey(list, entry) === path || entry[KEYS.member] === path);
    if (field === undefined || field[KEYS.child] !== undefined || isArrayMember(field[KEYS.member].slice(list[KEYS.records].length))) formInvalid(conditionRef, reasons.where_expression);
    return field!;
  }

  private compatibleComparison(left: ListCondition, right: ListCondition): boolean {
    if (left[KEYS.compare] !== right[KEYS.compare]) return false;
    const a = left.comparison;
    const b = right.comparison;
    return a !== undefined && b !== undefined && a.quantity === b.quantity && a.unit === b.unit && a.semantics === b.semantics && a.precision === b.precision;
  }

  private async coalesced(setRef: string, offered: readonly ListCondition[], list: ListEntry, raw: JsonValue, depth: number, child: boolean, consumer?: string): Promise<SetCondition> {
    const conditionRef = ref(setRef, planningConfig.where.groups.coalesce);
    if (!isObject(raw) || Object.keys(raw).length !== planningConfig.where.groups.minimum || !Array.isArray(raw.fields) || raw.fields.length < planningConfig.where.groups.minimum || new Set(raw.fields).size !== raw.fields.length || raw.fields.some((field) => typeof field !== "string") || raw.test === undefined) formInvalid(conditionRef, reasons.where_expression);
    const fields = (raw.fields as string[]).map((field) => this.scalarField(list, offered, field, conditionRef));
    if (new Set(fields.map((field) => field[KEYS.member])).size !== fields.length) formInvalid(conditionRef, reasons.where_expression);
    const first = fields[0]!;
    const allowed = first[KEYS.compare] === compareModes.fixed_values ? canonicalJson(await this.allowedValues(first)) : undefined;
    const compatible = (await Promise.all(fields.map(async (field) => first[KEYS.compare] === field[KEYS.compare] && (first[KEYS.compare] === compareModes.value ? first[KEYS.basis] === field[KEYS.basis] : first[KEYS.compare] === compareModes.fixed_values ? canonicalJson(await this.allowedValues(field)) === allowed && canonicalJson(first[KEYS.meanings] ?? {}) === canonicalJson(field[KEYS.meanings] ?? {}) : this.compatibleComparison(first, field))))).every(Boolean);
    if (!compatible) formInvalid(conditionRef, reasons.where_expression);
    const parsed = await this.condition(setRef, conditionRef, first, raw.test as JsonValue, depth + 1, child, false, { list, offered, where: {}, ...(consumer === undefined ? {} : { consumer }) });
    if (parsed.group || resourceSteps(parsed).length > 0 || parsed.child) formInvalid(conditionRef, reasons.where_expression);
    return { ...parsed, applied: appliedModes["after-reading"], coalesce: fields.map((field) => field[KEYS.member]) };
  }

  private async supplier(task: Deferred): Promise<void> {
    if (this.steps.has(task.ref)) return;
    const found = await this.loaded(task.source[KEYS.operation]);
    if (typeof found === "string") {
      this.block(task.ref, task.kind, interleave(texts.blocked_source, [task.source[KEYS.operation], found]));
      return;
    }
    const list = found.loaded.document[KEYS.lists]?.find((entry) => entry[KEYS.records] === task.source[KEYS.records]);
    this.steps.set(task.ref, {
      key: task.ref, operation: found.operation.id, name: found.operation.name, effect: found.operation.effect, role: task.role, serves: task.ref,
      ...(isChildList(task.source) ? {} : { source: task.source }), ...(list === undefined ? {} : { list }), ...(task.held === undefined ? {} : { held: task.held }), after: new Set(task.held === undefined ? [] : [task.held]),
    });
    await this.attachKin(task.ref, found.operation.id, task.source[KEYS.records]);
    const probes = await this.unlisted(task);
    if (probes !== undefined) this.steps.get(task.ref)!.if_unlisted = probes;
    const consumerStep = task.consumer;
    const bound = new Map<string, Binding>();
    for (const binding of task.source[KEYS.context] ?? []) {
      if (this.unfiltered.get(task.ref)?.includes(binding[KEYS.input])) continue;
      const value = binding[KEYS.value];
      const fromMember = binding[KEYS.from_member];
      const from = binding[KEYS.from];
      const fallback = binding[KEYS.fallback];
      if (value !== undefined) { bound.set(binding[KEYS.input], { kind: bindings.value, value }); continue; }
      if (fromMember !== undefined) { bound.set(binding[KEYS.input], { kind: bindings.record_member, member: fromMember }); continue; }
      if (from === undefined) {
        if (binding[KEYS.when_absent] === absenceRules["my-workspace"]) this.block(task.ref, task.kind, interleave(texts.why_my_workspace, [binding[KEYS.input], task.ref, binding[KEYS.input]]));
        continue;
      }
      const fromRef = ref(consumerStep, from);
      const fromInput = this.byRef.get(fromRef);
      const absent = fromInput === undefined || fromInput.state === states.left_out || fromInput.state === states.not_chosen;
      if (!absent) { bound.set(binding[KEYS.input], { kind: bindings.context, ref: fromRef }); continue; }
      switch (binding[KEYS.when_absent]) {
        case absenceRules.fallback:
          if (fallback !== undefined) bound.set(binding[KEYS.input], { kind: bindings.context, ref: ref(consumerStep, fallback) });
          break;
        case absenceRules["my-workspace"]:
          this.block(task.ref, task.kind, interleave(texts.why_my_workspace, [fromRef, task.ref, fromRef]));
          bound.set(binding[KEYS.input], { kind: bindings.context, ref: fromRef });
          break;
        case absenceRules["resolve-independently"]:
          break;
        default:
          bound.set(binding[KEYS.input], { kind: bindings.context, ref: fromRef });
      }
    }
    const filter = isChildList(task.source) ? undefined : task.source[KEYS.match_filter];
    if (filter !== undefined && !isChildList(task.source)) {
      const served = this.byRef.get(task.ref)?.binding;
      const text = filterText(filter, task.source, this.conditionMatches.get(task.ref)?.match ?? (served?.kind === bindings.select ? served.match : undefined));
      if (text === undefined) this.block(task.ref, task.kind, interleave(texts.blocked_unfiltered, [listLabel(task.source)]));
      else bound.set(filter[KEYS.input], { kind: bindings.value, value: text });
    }
    const context: StepContext = { key: task.ref, operation: found.operation, loaded: found.loaded, form: found.form, bound, consumer: task.ref, depth: task.depth + 1 };
    for (const condition of task.role === roles.selection ? this.setFilters(task.ref) : []) {
      if (condition.filter === undefined) continue;
      if (condition.resource_step !== undefined) bound.set(condition.filter[KEYS.input], { kind: bindings.context, ref: condition.resource_step });
      else if (condition.value !== undefined) bound.set(condition.filter[KEYS.input], { kind: bindings.value, value: condition.value });
      else continue;
      for (const setting of condition.filter[KEYS.with] ?? []) bound.set(setting[KEYS.input], { kind: bindings.value, value: setting[KEYS.value] });
    }
    await this.members(context);
  }

  private async unlisted(task: Deferred): Promise<UnlistedProbe[] | undefined> {
    const binding = this.byRef.get(task.ref)?.binding;
    const ids = binding?.kind === bindings.select ? [binding.id] : binding?.kind === bindings.each ? binding.elements.map((element) => element.id) : [];
    if (!ids.some((id) => id !== undefined)) return undefined;
    const readers = this.corpus.readers(task.source);
    const goals = new Set(this.goalSteps.map((key) => this.steps.get(key)!.operation));
    const lists = readers.filter((reader) => reader.kind === readerKinds.list);
    const chosen = [readers.find((reader) => reader.kind === readerKinds.record), lists.find((reader) => goals.has(reader.operation)) ?? lists[0]];
    const probes: UnlistedProbe[] = [];
    for (const reader of chosen) {
      if (reader === undefined) continue;
      const found = await this.loaded(reader.operation);
      if (typeof found !== "string") probes.push({ ...reader, name: found.operation.name });
    }
    return probes;
  }

  private async attachKin(stepKey: string, operation: string, records: string): Promise<void> {
    const entries: PlanKin[] = [];
    for (const read of this.corpus.kin.reads(operation, records)) {
      if (read.unavailable !== undefined) {
        entries.push({ group: read.group, resource: read[KEYS.resource], operation: read[KEYS.with][KEYS.operation], name: this.corpus.operation(read[KEYS.with][KEYS.operation])?.name ?? "", list: read[KEYS.with][KEYS.records], writes: [], unavailable: read.unavailable });
        continue;
      }
      const found = await this.loaded(read[KEYS.with][KEYS.operation]);
      if (typeof found === "string") continue;
      const also: string[] = [];
      for (const input of read[KEYS.inputs] ?? []) {
        if (input[KEYS.and_own_source] !== true) continue;
        const source = found.loaded.document[KEYS.members].find((member) => member[KEYS.member] === input[KEYS.input])?.[KEYS.source];
        if (!isIdentitySource(source)) continue;
        if (typeof await this.loaded(source[KEYS.operation]) !== "string") also.push(source[KEYS.operation]);
      }
      entries.push({ group: read.group, resource: read[KEYS.resource], operation: read[KEYS.with][KEYS.operation], name: found.operation.name, list: read[KEYS.with][KEYS.records], ...(also.length ? { also_reads: also } : {}), writes: (read[KEYS.writes] ?? []).map((write) => write[KEYS.operation]) });
    }
    if (!entries.length) return;
    this.steps.get(stepKey)!.in_kind = entries;
    this.kinUsed = true;
  }

  private setFilters(setRef: string): readonly SetCondition[] {
    const input = this.byRef.get(setRef);
    if (input?.binding?.kind !== bindings.set) return [];
    return input.binding.where.filter((condition) => condition.applied === appliedModes.filter && condition.compare !== compareModes.value && condition.tests === undefined && condition.filter !== undefined && (condition.value !== undefined || condition.resource_step !== undefined));
  }

  private async listConditions(source: IdentitySource, list: ListEntry): Promise<string> {
    const supplier = this.corpus.valueSource(source[KEYS.operation]);
    const key = isLoaded(supplier) && (supplier.document[KEYS.lists] ?? []).length > 1 ? ref(source[KEYS.operation], source[KEYS.records]) : source[KEYS.operation];
    if (this.lists.has(key)) return key;
    const conditions = await this.offeredConditions(list);
    const children = conditions.some(isChildRow);
    const several = list[KEYS.conditions].some((condition) => !perRecord(condition) && valueOperatorsFor(condition[KEYS.compare], true).length > 0);
    const fragments = list[KEYS.conditions].some((condition) => fragmentOperators(condition).length > 0);
    const bounds = list[KEYS.conditions].some((condition) => takesOperators(condition[KEYS.compare]));
    const forms = [...(conditions.length ? [forms_.absent] : []), ...(several ? [forms_.several_values] : []), ...(fragments ? [forms_.fragment] : []), ...(bounds ? [forms_.bounds] : []), ...(children ? [forms_.child_list] : []), ...(conditions.length ? [forms_.expressions] : [])];
    this.childRows.set(key, childRowsByMember(conditions));
    this.lists.set(key, { list: listLabel(source), conditions: indexRows(conditions) as unknown as JsonValue, ...(forms.length ? { forms } : {}) });
    return key;
  }

  private childListName(child: ChildList): string {
    return this.corpus.operation(child[KEYS.operation])?.name ?? child[KEYS.operation];
  }

  private memberLabel(key: string, condition: ListCondition): string {
    const child = condition[KEYS.child];
    return child === undefined ? key : childLabel(key, this.childListName(child));
  }

  private referencedLists(): Record<string, JsonObject> {
    const used = new Set([...this.questions.map((question) => (question.answer_forms.set as JsonObject | undefined)?.conditions_in).filter((key): key is string => typeof key === "string"), ...this.readConditions.map((entry) => entry.conditions_in)]);
    return Object.fromEntries([...this.lists].filter(([key]) => used.has(key)));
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
      ...(list[KEYS.conditions].some((other) => other !== condition && !isArrayMember(other[KEYS.member].slice(list[KEYS.records].length)) && this.compatibleComparison(condition, other)) ? { field_operand: { field: planningConfig.where.field_path } } : {}),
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
    for (const condition of list[KEYS.conditions].filter((entry) => this.offerable(entry))) {
      const child = condition[KEYS.child];
      if (child === undefined) { offered.push(await this.offeredCondition(list, condition, false)); continue; }
      const inner = this.childList(child)!;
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

  private async fixed(context: StepContext, member: ValueMember, required: boolean): Promise<void> {
    const source = member[KEYS.source] as FixedSource;
    const key = ref(context.key, member[KEYS.member]);
    const answer = this.answer(key);
    const fixedValue = source[KEYS.fixed_value];
    const meanings = member[KEYS.meanings];
    if (fixedValue !== undefined) {
      if (answer !== undefined) formInvalid(key, reasons.not_answerable);
      this.record(this.base(context, member, required, states.fixed, { binding: { kind: bindings.value, value: fixedValue } }));
      return;
    }
    const allowed = await this.allowedValues(source);
    const shown = await this.offeredValues(source);
    const instruction = context.form.instruction?.(member[KEYS.member]);
    const question = (): Question => ({
      ref: key, kind: valueKinds.fixed_values, ask: interleave(texts.fixed_ask, [inputLabel(context, member[KEYS.member])]),
      why: inputReason(context),
      answer_forms: { ...shown.view, ...(meanings === undefined ? {} : { meanings: namesOf(meanings) }), ...(source[KEYS.applies_to] === undefined ? {} : { each_element: true }), ...(instruction === undefined ? {} : { instruction }) },
    });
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
        this.record(this.base(context, member, required, states.unresolved));
        this.questions.push({ ...question(), why: inputReason(context), answer_forms: { ...this.clarify(inputLabel(context, member[KEYS.member]), open, allowed, meanings, reason, shown), ...(source[KEYS.applies_to] === undefined ? {} : { each_element: true }), ...(instruction === undefined ? {} : { instruction }) } });
        return;
      }
      const value = listed ? reshaped(given, [...mapped as JsonValue[]]) : mapped[0]!;
      const changed = items.some((item, index) => !sameWritten(mapped[index]!, item));
      this.record(this.base(context, member, required, states.stated, { binding: { kind: bindings.value, value }, ...answered, ...(changed ? { mapped_from: given } : {}) }));
      return;
    }
    if (required && shown.current.length === 1 && source[KEYS.applies_to] === undefined) {
      this.record(this.base(context, member, required, states.fixed, { binding: { kind: bindings.value, value: shown.current[0]! } }));
      return;
    }
    if (!required) {
      this.fixedOptions.set(key, { view: shown.view, ...(meanings === undefined ? {} : { meanings }), ...(instruction === undefined ? {} : { instruction }) });
      this.record(this.base(context, member, required, states.left_out));
      return;
    }
    this.record(this.base(context, member, required, states.unresolved));
    this.questions.push(question());
  }

  private person(context: StepContext, member: ValueMember, required: boolean, exact: boolean, ask?: string, remedy?: string): void {
    const key = ref(context.key, member[KEYS.member]);
    const answer = this.answer(key);
    if (answer !== undefined) {
      if (answer.from_record !== undefined) {
        this.fromRecord.push({ ref: key, step: context.key, set: answer.from_record.set, member: answer.from_record.member });
        this.record(this.base(context, member, required, states.from_record, { binding: { kind: bindings.from_record, set: answer.from_record.set, member: answer.from_record.member }, ...answered }));
        return;
      }
      if (answer.set !== undefined) {
        const named = answer.set;
        if (named === wholeSet || "where" in named || exact || !takesFileSet(context, member)) formInvalid(key, reasons.file_set_not_allowed);
        const chosen = { ref: key, step: context.key, fills: false };
        this.selected.push(chosen);
        this.record(this.base(context, member, required, states.set, { binding: { kind: bindings.set, step: key, where: [], files: named }, ...answered }));
        return;
      }
      if (answer.files !== undefined) {
        if (exact || !takesFile(context, member)) formInvalid(key, reasons.file_not_allowed);
        this.record(this.base(context, member, required, states.stated, { binding: { kind: bindings.files, paths: [...answer.files] }, ...answered }));
        return;
      }
      if (answer.file !== undefined) {
        if (exact || !takesFile(context, member)) formInvalid(key, reasons.file_not_allowed);
        this.record(this.base(context, member, required, states.stated, { binding: { kind: bindings.file, path: answer.file }, ...answered }));
        return;
      }
      if (answer.value === undefined) formInvalid(key, reasons.value_required);
      const stated = answer.per_element === true && Array.isArray(answer.value) ? answer.value.filter((value) => value !== null) : [answer.value];
      checkValue(context, member, key, answer.value, remedy);
      if ((exact || member[KEYS.existing] !== undefined || member[KEYS.accepts] !== undefined) && stated.some(blank)) formInvalid(key, reasons.value_blank);
      checkAccepted(member, key, stated);
      this.record(this.base(context, member, required, states.stated, { binding: { kind: bindings.value, value: answer.value }, ...answered }));
      return;
    }
    if (member[KEYS.qualifies] !== undefined) this.qualifiers.push({ ref: key, context, member });
    if (!required) { this.record(this.base(context, member, required, states.left_out)); return; }
    this.record(this.base(context, member, required, states.unresolved));
    const question = member[KEYS.kind] === valueKinds.gap
      ? { ...personQuestion(context, member), ask: ask ?? interleave(texts.gap_external_ask, [inputLabel(context, member[KEYS.member]), member[KEYS.gap] ?? ""]) }
      : personQuestion(context, member);
    this.personQuestions.push({ ref: key, step: context.key, question });
  }

  private sameRecord(context: StepContext, member: ValueMember, required: boolean): void {
    const source = member[KEYS.source] as SameRecordSource;
    const key = ref(context.key, member[KEYS.member]);
    if (this.answer(key) !== undefined) formInvalid(key, reasons.not_answerable);
    const anchor = this.byRef.get(ref(context.key, source[KEYS.input]));
    const absent = anchor === undefined || anchor.state === states.left_out || anchor.state === states.not_chosen;
    if (absent) {
      const rule = source[KEYS.when_anchor_absent];
      if (typeof rule === "object") { this.record(this.base(context, member, required, states.fixed, { binding: { kind: bindings.value, value: rule[KEYS.value] } })); return; }
      this.record(this.base(context, member, required, states.left_out));
      this.unanswerable.add(key);
      return;
    }
    const allowed = source[KEYS.allowed];
    this.record(this.base(context, member, required, states.same_record, { binding: { kind: bindings.same_record, anchor: anchor.ref, record_member: source[KEYS.record_member], ...(allowed === undefined ? {} : { allowed: allowed[KEYS.enum_ref] }) } }));
  }

  private option(context: StepContext, member: ValueMember, required: boolean): void {
    const key = ref(context.key, member[KEYS.member]);
    const answer = this.answer(key);
    if (answer === undefined && required) { this.person(context, member, required, false); return; }
    if (answer === undefined) { this.record(this.base(context, member, required, states.left_out)); return; }
    if (answer.value === undefined) formInvalid(key, reasons.value_required);
    checkValue(context, member, key, answer.value);
    this.record(this.base(context, member, required, states.stated, { binding: { kind: bindings.value, value: answer.value }, ...answered }));
  }

  private runtimeValue(context: StepContext, member: ValueMember, required: boolean): void {
    const source = member[KEYS.source] as RuntimeSource;
    const key = ref(context.key, member[KEYS.member]);
    const answer = this.answer(key);
    const chosen = runtime.client_chosen_handlers.includes(source[KEYS.handled_by]);
    if (chosen && answer !== undefined && answer.token === undefined) { this.person(context, member, required, true); return; }
    if (answer !== undefined) {
      this.record(this.base(context, member, required, states.stated, { binding: { kind: bindings.token, token: answerToken(key, answer) }, ...answered }));
      return;
    }
    const producedBy = source[KEYS.produced_by];
    const returns = source[KEYS.returns];
    if (producedBy !== undefined && returns !== undefined) {
      const producers = this.earlierProducer(context, [producedBy]);
      if (producers.length === 1) {
        this.record(this.base(context, member, required, states.supplied_by_step, { binding: { kind: bindings.hand_over, step: producers[0]!, returns, ...(source[KEYS.state] === undefined ? {} : { state: source[KEYS.state] }) } }));
        const producerContext = source[KEYS.context];
        if (producerContext !== undefined) this.producerContexts.push({ consumer: context.key, producer: producers[0]!, context: producerContext });
        return;
      }
    }
    if (runtime.implemented_handlers.includes(source[KEYS.handled_by])) { this.record(this.base(context, member, required, states.runtime, { binding: { kind: bindings.runtime, handled_by: source[KEYS.handled_by] } })); return; }
    if (chosen) { this.person(context, member, required, true); return; }
    if (!required) { this.record(this.base(context, member, required, states.left_out)); this.unanswerable.add(key); return; }
    this.record(this.base(context, member, required, states.blocked));
    this.block(key, member[KEYS.kind], interleave(texts.blocked_runtime, [source[KEYS.handled_by]]));
  }

  private async lookupKind(context: StepContext, by: string, known: Known): Promise<JsonValue | undefined> {
    const preset = known.presets.get(by);
    if (preset !== undefined) return preset.value;
    const bound = context.bound.get(by);
    if (bound?.kind === bindings.value) return bound.value;
    const sibling = context.loaded.document[KEYS.members].find((entry) => entry[KEYS.member] === by);
    const given = this.given[ref(context.key, by)]?.value;
    if (sibling?.[KEYS.kind] !== valueKinds.fixed_values) return undefined;
    const source = sibling[KEYS.source] as FixedSource;
    if (source[KEYS.fixed_value] !== undefined) return source[KEYS.fixed_value];
    return given === undefined ? undefined : mapAllowedValue(given, await this.allowedValues(source), sibling[KEYS.meanings]);
  }

  private async lookup(context: StepContext, member: ValueMember, required: boolean, lookup: Lookup, known: Known): Promise<void> {
    const key = ref(context.key, member[KEYS.member]);
    const given = Object.hasOwn(this.given, key) ? this.given[key]! : undefined;
    const named = given?.match !== undefined;
    const by = inputLabel(context, lookup[KEYS.by]);
    const kind = await this.lookupKind(context, lookup[KEYS.by], known);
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
      if (required && asked) { this.record(this.base(context, member, required, states.awaiting_choice)); return; }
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
      if (!required) { this.record(this.base(context, member, required, states.left_out)); return; }
      this.record(this.base(context, member, required, states.unresolved));
      this.questions.push(lookupQuestion(context, member, kind, source));
      return;
    }
    this.used.add(key);
    const spec = selectSpec(key, given, source, (source) => this.listOf(source));
    this.record(this.base(context, member, required, states.stated, { binding: { kind: bindings.select, ...spec }, ...answered }));
    this.deferred.push({ ref: key, consumer: context.key, depth: context.depth, kind: member[KEYS.kind], source, role: roles.lookup });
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
    if (this.answer(key) !== undefined) formInvalid(key, reasons.not_answerable);
    this.record(this.base(context, member, required, required ? states.blocked : states.left_out));
    this.unanswerable.add(key);
    if (required) this.block(key, member[KEYS.kind], interleave(texts.blocked_gap, [member[KEYS.gap] ?? ""]));
  }

  private finishHandOverContexts(): void {
    const sections = new Set(Object.keys(sourcesConfig.addresses.request_sections));
    for (const entry of this.handOverContexts) {
      for (const binding of entry.context) {
        const key = ref(entry.consumer, binding[KEYS.input]);
        const consumer = this.byRef.get(key);
        if (consumer === undefined || consumer.state !== states.unresolved && consumer.state !== states.left_out) continue;
        const section = binding[KEYS.from_producer].slice(0, binding[KEYS.from_producer].indexOf(sourcesConfig.addresses.separator));
        const value: Binding = sections.has(section) ? { kind: bindings.context, ref: ref(entry.producer, binding[KEYS.from_producer]) } : { kind: bindings.hand_over, step: entry.producer, returns: binding[KEYS.from_producer] };
        this.replace({ ...consumer, state: value.kind === bindings.context ? states.context : states.supplied_by_step, binding: value });
        for (let index = this.questions.length - 1; index >= 0; index -= 1) if (this.questions[index]!.ref === key) this.questions.splice(index, 1);
        for (let index = this.personQuestions.length - 1; index >= 0; index -= 1) if (this.personQuestions[index]!.ref === key) this.personQuestions.splice(index, 1);
      }
    }
  }

  private followUps(): FollowUp[] {
    const goals = new Set(this.request.goal.operations);
    const found: FollowUp[] = [];
    for (const key of this.goalSteps) {
      const operation = this.steps.get(key)!.operation;
      for (const result of this.corpus.results(operation)) {
        if (goals.has(result.result_operation) || found.some((entry) => entry.step === key && entry.result_operation === result.result_operation)) continue;
        found.push({ step: key, operation, ...result });
      }
    }
    return found;
  }

  private finishProducerContexts(): void {
    const settled = (input: PlanInput): boolean => input.state !== states.unresolved && input.state !== states.left_out;
    const unask = (key: string): void => {
      for (let index = this.questions.length - 1; index >= 0; index -= 1) if (this.questions[index]!.ref === key) this.questions.splice(index, 1);
      for (let index = this.personQuestions.length - 1; index >= 0; index -= 1) if (this.personQuestions[index]!.ref === key) this.personQuestions.splice(index, 1);
    };
    for (const entry of this.producerContexts) {
      for (const binding of entry.context) {
        const from = binding[KEYS.from];
        if (from === undefined) continue;
        const producerRef = ref(entry.producer, binding[KEYS.input]);
        const consumerRef = ref(entry.consumer, from);
        const producer = this.byRef.get(producerRef);
        const consumer = this.byRef.get(consumerRef);
        if (producer === undefined || consumer === undefined) continue;
        if (!settled(producer) && (settled(consumer) || consumer.state === states.unresolved)) {
          this.replace({ ...producer, state: states.context, binding: { kind: bindings.context, ref: consumerRef } });
          unask(producerRef);
        } else if (settled(producer) && consumer.state === states.unresolved) {
          this.replace({ ...consumer, state: states.context, binding: { kind: bindings.context, ref: producerRef } });
          unask(consumerRef);
        }
      }
    }
  }

  private compatible(left: IdentitySource | undefined, right: IdentitySource | undefined): boolean {
    if (left === undefined || right === undefined) return false;
    const inputs = (source: IdentitySource): string => (source[KEYS.context] ?? []).map((binding) => binding[KEYS.input]).sort().join(texts.list_separator);
    return left[KEYS.operation] === right[KEYS.operation] && left[KEYS.records] === right[KEYS.records] && left[KEYS.scope] === right[KEYS.scope] && inputs(left) === inputs(right);
  }

  private sameAsCandidates(key: string, source: IdentitySource): string[] {
    return this.inputs.filter((input) => input.kind === valueKinds.identity && input.ref !== key && input.state !== states.left_out && input.state !== states.not_chosen && this.compatible(source, this.identitySources.get(input.ref))).map((input) => input.ref);
  }

  private finishSameAs(): void {
    for (const entry of this.sameAs) {
      const target = this.byRef.get(entry.target);
      const source = this.identitySources.get(entry.ref)!;
      if (this.byRef.get(this.resolveSameAs(entry.ref))?.binding?.kind === bindings.same_as) formInvalid(entry.ref, texts.selection_dependency_cycle);
      checkSameAsTarget(entry.ref, target, this.compatible(source, this.identitySources.get(entry.target)), () => this.sameAsCandidates(entry.ref, source));
    }
  }

  private resolveSameAs(key: string, seen = new Set<string>()): string {
    const input = this.byRef.get(key);
    if (input?.binding?.kind !== bindings.same_as || seen.has(key)) return key;
    seen.add(key);
    return this.resolveSameAs(input.binding.ref, seen);
  }

  private inputSets(input: PlanInput | undefined, seen = new Set<string>()): PlannedSet[] {
    if (input === undefined || seen.has(input.ref)) return [];
    seen.add(input.ref);
    const own = this.selected.find((set) => set.ref === input.ref);
    if (own !== undefined) return [own];
    const binding = input.binding;
    switch (binding?.kind) {
      case bindings.context: case bindings.same_as: return this.inputSets(this.byRef.get(binding.ref), seen);
      case bindings.same_record: return this.inputSets(this.byRef.get(binding.anchor), seen);
      case bindings.from_record: return this.inputSets(this.byRef.get(binding.set), seen);
      case bindings.hand_over: return [...this.groupOf(binding.step)];
      case bindings.select: case bindings.each:
        return this.inputs.filter((entry) => entry.step === input.ref).flatMap((entry) => this.inputSets(entry, seen));
      default: return [];
    }
  }

  private pairing(step: string, parent: PlannedSet, child: PlannedSet): SetRelation | undefined {
    const key = ref(step, refs.relationship_marker, parent.ref, child.ref);
    const answer = this.answer(key);
    if (answer === undefined) {
      this.questions.push({
        ref: key, kind: questionKinds.choice,
        ask: interleave(texts.relationship_ask, [parent, child].map((set) => set.source === undefined ? set.source_ref ?? set.ref : interleave(texts.relationship_set, [listLabel(set.source), set.source_ref ?? set.ref]))), why: texts.relationship_why,
        facts: { parent: parent.ref, child: child.ref },
        answer_forms: { value: { pairs: texts.relationship_pairs, all_combinations: texts.relationship_all } },
      });
      return undefined;
    }
    if (answer.value === refs.all_combinations) return { parent: parent.ref, child: child.ref };
    if (!Array.isArray(answer.value) || !answer.value.length) formInvalid(key, reasons.relationship_answer);
    const pairs = answer.value.map((pair) => {
      if (!isObject(pair) || Object.keys(pair).some((key) => !refs.relationship_fields.includes(key)) || typeof pair.parent !== "string" || !pair.parent.trim()
          || typeof pair.child !== "string" || !pair.child.trim()) formInvalid(key, reasons.relationship_answer);
      return { parent: pair.parent, child: pair.child };
    });
    return { parent: parent.ref, child: child.ref, pairs };
  }

  private nativeOwners(set: PlannedSet, found = new Set<PlannedSet>()): Set<PlannedSet> {
    for (const input of this.inputs) {
      if (input.step !== (set.source_ref ?? set.ref)) continue;
      for (const owner of this.inputSets(input)) {
        if (found.has(owner)) continue;
        found.add(owner);
        this.nativeOwners(owner, found);
      }
    }
    return found;
  }

  private scopeChain(step: string, targets: readonly PlannedSet[]): PlannedSet[] {
    const parents = new Map<PlannedSet, Set<PlannedSet>>();
    const visit = (set: PlannedSet): void => {
      if (parents.has(set)) return;
      const previous = this.groups.find((group) => group.at(-1)?.ref === (set.source_ref ?? set.ref));
      const inputs = this.inputs.filter((input) => input.step === (set.source_ref ?? set.ref));
      const dependencies = new Set(previous?.slice(0, -1) ?? inputs.flatMap((input) => this.inputSets(input)));
      parents.set(set, dependencies);
      for (const parent of dependencies) visit(parent);
    };
    const reused = new Set(targets.flatMap((set) => set.source_ref === undefined ? [] : [set.source_ref]));
    for (const set of targets) if (!reused.has(set.ref)) visit(set);
    const chain: PlannedSet[] = [];
    const done = new Set<PlannedSet>();
    while (done.size !== parents.size) {
      const ready = [...parents].filter(([set, needs]) => !done.has(set) && [...needs].every((parent) => done.has(parent)));
      const entry = ready.find(([set]) => !set.fills) ?? ready[0];
      if (entry === undefined) formInvalid(step, texts.selection_dependency_cycle);
      const [selection, needs] = entry;
      const outer = chain.at(-1);
      const seenAt = this.groups.find((group) => group.some((set) => set.ref === selection.ref));
      const prior = seenAt?.slice(0, seenAt.findIndex((set) => set.ref === selection.ref));
      const differentOwners = prior !== undefined && (prior.length !== chain.length || prior.some((set, i) => set.ref !== chain[i]?.ref));
      const next = differentOwners
        ? { ...selection, ref: ref(step, refs.relationship_marker, selection.ref), source_ref: selection.source_ref ?? selection.ref, step }
        : selection;
      if (outer && ![...needs].some((set) => set.ref === outer.ref || set.ref === outer.source_ref)) {
        const existing = this.relations.get(next.ref);
        if (!existing || existing.parent !== outer.ref) {
          const relationship = this.pairing(step, outer, selection);
          if (relationship) {
            const native = this.nativeOwners(selection);
            const ancestors = chain.filter((candidate) => [...native].some((set) => set.ref === candidate.ref || set.ref === candidate.source_ref)).map((set) => set.ref);
            this.relations.set(next.ref, { ...relationship, child: next.ref, ...(ancestors.length ? { ancestors } : {}) });
          }
        }
      }
      chain.push(next);
      done.add(selection);
    }
    return chain;
  }

  private groupOf(step: string): readonly PlannedSet[] {
    const repeat = this.steps.get(step)?.repeat;
    return this.groups.find((group) => group.at(-1)?.ref === repeat) ?? [];
  }

  private recordMembers(set: PlannedSet): string[] {
    if (set.source === undefined) return [...planningConfig.content.file_set.members];
    const name = set.source[KEYS.name];
    return [...new Set([...set.source[KEYS.match_on], ...(name === null ? [] : [name]), ...(set.list?.[KEYS.show] ?? [])])];
  }

  private shortOf(set: PlannedSet, member: string): string {
    return set.source === undefined ? member : shortMember(set.source[KEYS.records], member);
  }

  private requestCollections(step: string, targets: readonly PlannedSet[]): PlannedSet[] {
    const lists = [...new Set(targets)].filter((set) => set.step === step && set.fills);
    if (lists.length <= 1) return [];
    const containers = new Set(lists.map((set) => this.byRef.get(set.ref)!.member.split(refs.array_marker)[0]));
    if (containers.size !== lists.length) return [];
    const parentsOf = (set: PlannedSet) => this.inputs
      .filter((input) => input.step === (set.source_ref ?? set.ref))
      .flatMap((input) => this.inputSets(input).map((parent) => parent.ref));
    const ownership = canonicalJson([...new Set(parentsOf(lists[0]!))].sort());
    return lists.every((set) => canonicalJson([...new Set(parentsOf(set))].sort()) === ownership) ? lists : [];
  }

  private finishSet(): void {
    if (!this.selected.length) return;
    for (const key of this.goalSteps) {
      const inputs = this.inputs.filter((input) => input.step === key);
      for (const input of inputs) {
        const binding = input.binding;
        if (binding?.kind !== bindings.same_as) continue;
        const source = this.selected.find((set) => set.ref === binding.ref) ?? this.selected.find((set) => set.ref === this.resolveSameAs(binding.ref));
        const fills = this.listInputs.has(input.ref);
        if (source && (fills || source.fills !== fills)) {
          this.selected.push({ ...source, ref: input.ref, source_ref: source.ref, step: key, fills });
        }
      }
      const targets = inputs.flatMap((input) => this.inputSets(input));
      const lists = this.requestCollections(key, targets);
      const chain = this.scopeChain(key, targets.filter((target) => !lists.slice(1).includes(target)));
      if (lists.length) this.collections.set(chain.at(-1)!.ref, lists.map((set) => set.ref));
      const leaf = chain.at(-1);
      if (!leaf) {
        this.once.push(key);
        const guidance = this.contentReads(key);
        if (guidance && this.groups.length) {
          for (const [index, question] of this.questions.entries()) {
            if (this.byRef.get(question.ref)?.step === key) this.questions[index] = { ...question, why: question.why + guidance };
          }
        }
        continue;
      }
      this.steps.get(key)!.repeat = leaf.ref;
      if (!this.groups.some((group) => group.at(-1)?.ref === leaf.ref)) this.groups.push(chain);
    }
    const used = new Set(this.groups.flatMap((group) => group.flatMap((set) => [set.ref, set.source_ref ?? set.ref, ...(this.collections.get(set.ref) ?? [])])));
    for (const selection of this.selected) {
      if (!used.has(selection.ref)) this.block(selection.ref, states.set, texts.selection_consumer_missing);
    }
    for (const step of this.steps.values()) {
      if (step.role !== roles.lookup) continue;
      const targets = this.inputs.filter((input) => input.step === step.key).flatMap((input) => this.inputSets(input));
      const served = step.serves === undefined ? undefined : this.byRef.get(step.serves)?.step;
      const chain = served === undefined ? [] : this.groupOf(served);
      const scope = chain.findLast((candidate) => targets.some((target) => target.ref === candidate.ref || target.ref === candidate.source_ref));
      if (!scope) continue;
      step.repeat = scope.ref;
      const input = this.byRef.get(step.serves!);
      if (input?.binding?.kind !== bindings.select || !this.listInputs.has(input.ref)) continue;
      const end = input.member.lastIndexOf(refs.array_marker);
      if (end < 0) continue;
      const row = input.member.slice(0, end + refs.array_marker.length);
      if (!this.inputs.some((other) => other.step === input.step && other.member.startsWith(row) && this.arrayDepth(other) > 0)) {
        this.replace({ ...input, binding: { kind: bindings.each, elements: [input.binding] } });
      }
    }
  }

  private throughSet(input: PlanInput | undefined, seen = new Set<string>()): boolean {
    const binding = input?.binding;
    if (input === undefined || binding === undefined || seen.has(input.ref)) return false;
    seen.add(input.ref);
    switch (binding.kind) {
      case bindings.set: case bindings.from_record: case bindings.record_member: return true;
      case bindings.same_as: case bindings.context: return this.throughSet(this.byRef.get(binding.ref), seen);
      case bindings.same_record: return this.throughSet(this.byRef.get(binding.anchor), seen);
      default: return false;
    }
  }

  private duringRun(step: PlanStep, waited: readonly string[], goals: ReadonlySet<string>): boolean {
    const goal = this.servedGoal(step, goals);
    return goal !== undefined && waited.every((key) => !this.selected.length || this.once.includes(key) || this.groupOf(goal).some((set) => set.ref === this.steps.get(key)?.repeat));
  }

  private servedGoal(step: Pick<PlanStep, "role" | "serves"> | undefined, goals: ReadonlySet<string>): string | undefined {
    const served = step?.role === roles.lookup && step.serves !== undefined ? this.byRef.get(step.serves)?.step : undefined;
    return served === undefined || goals.has(served) ? served : this.servedGoal(this.steps.get(served), goals);
  }

  private finishFromRecord(): void {
    for (const entry of this.fromRecord) {
      const group = this.groupOf(entry.step);
      const set = group.find((candidate) => candidate.ref === entry.set || candidate.source_ref === entry.set);
      const step = this.steps.get(entry.step);
      const members = set === undefined ? [] : this.recordMembers(set);
      const full = set === undefined ? undefined : members.find((candidate) => this.shortOf(set, candidate) === entry.member);
      if (set === undefined || step?.repeat !== group.at(-1)?.ref || full === undefined) {
        formInvalid(entry.ref, reasons.from_record_target + (set === undefined ? "" : [...new Set(members.map((candidate) => this.shortOf(set, candidate)))].join(texts.list_separator)));
      }
      const input = this.byRef.get(entry.ref)!;
      this.replace({ ...input, binding: { kind: bindings.from_record, set: entry.set, member: full } });
    }
  }

  private finishQualifiers(): void {
    for (const entry of this.qualifiers) {
      const input = this.byRef.get(entry.ref);
      if (input === undefined || input.state !== states.left_out) continue;
      const supplied = (entry.member[KEYS.qualifies] ?? []).filter((qualified) => {
        const target = this.byRef.get(ref(entry.context.key, qualified));
        return target !== undefined && !([states.left_out, states.not_chosen, states.awaiting_choice, states.blocked] as readonly InputState[]).includes(target.state);
      });
      if (!supplied.length) continue;
      this.replace({ ...input, state: states.unresolved });
      this.personQuestions.push({ ref: entry.ref, step: entry.context.key, question: personQuestion(entry.context, entry.member, interleave(texts.why_qualifies, [supplied.map(memberName).join(texts.list_separator)])) });
    }
  }

  private withRecordForm(stepKey: string, question: Question): Question {
    const group = this.groupOf(stepKey);
    const set = group.at(-1);
    if (set === undefined) return question;
    const ancestors = group.slice(0, -1);
    const parent = ancestors.at(-1);
    const form = (target: PlannedSet): JsonObject => ({ set: target.ref, members: [...new Set(this.recordMembers(target).map((entry) => this.shortOf(target, entry)))] });
    return { ...question, ask: interleave(texts.person_per_record_ask, [question.ref]), answer_forms: { ...question.answer_forms, from_record: { ...form(set), ...(parent ? { outer: form(parent) } : {}), ...(ancestors.length > 1 ? { ancestors: ancestors.map(form) } : {}) } } };
  }

  private producer(key: string, seen = new Set<string>()): string | undefined {
    if (seen.has(key)) return undefined;
    seen.add(key);
    const input = this.byRef.get(key);
    const binding = input?.binding;
    if (binding === undefined) return this.steps.has(key) ? key : undefined;
    switch (binding.kind) {
      case bindings.select: case bindings.set: return binding.step;
      case bindings.each: return key;
      case bindings.hand_over: return binding.step;
      case bindings.same_as: case bindings.context: return this.producer(binding.ref, seen);
      case bindings.same_record: return this.producer(binding.anchor, seen);
      default: return undefined;
    }
  }

  private ordered(): PlanStep[] {
    for (const input of this.inputs) {
      const step = this.steps.get(input.step);
      if (step === undefined || input.binding === undefined) continue;
      const producer = this.producer(input.ref);
      if (producer !== undefined && producer !== step.key && this.steps.has(producer)) step.after.add(producer);
      if (input.binding.kind !== bindings.set) continue;
      for (const condition of conditionLeaves(input.binding.where)) {
        for (const step of resourceSteps(condition)) if (this.steps.has(step)) this.steps.get(input.binding.step)?.after.add(step);
        if (condition.child !== undefined && this.steps.has(input.binding.step)) this.steps.get(condition.child.step)?.after.add(input.binding.step);
      }
    }
    for (const step of this.steps.values()) {
      for (const match of step.source?.[KEYS.match] ?? []) {
        const consumer = step.serves === undefined ? undefined : this.byRef.get(step.serves)?.step;
        const producer = consumer === undefined ? undefined : this.producer(ref(consumer, match[KEYS.equals]));
        if (producer !== undefined && producer !== step.key) step.after.add(producer);
      }
    }
    const result: PlanStep[] = [];
    const placed = new Set<string>();
    const visiting = new Set<string>();
    const visit = (step: MutableStep): void => {
      if (placed.has(step.key) || visiting.has(step.key)) return;
      visiting.add(step.key);
      for (const before of step.after) { const other = this.steps.get(before); if (other !== undefined) visit(other); }
      visiting.delete(step.key);
      placed.add(step.key);
      const match = this.conditionMatches.get(step.key);
      result.push(Object.freeze({ ...step, after: Object.freeze([...step.after]), ...(match === undefined ? {} : { condition_match: match }) }));
    };
    for (const step of this.steps.values()) visit(step);
    return result;
  }

  private levelsOf(member: string, marker: string): number {
    return member.split(marker).length - 1;
  }

  private arrayDepth(input: PlanInput, seen = new Set<string>()): number {
    const binding = input.binding;
    if (binding === undefined || seen.has(input.ref)) return 0;
    seen.add(input.ref);
    const selection = this.selected.find((set) => set.ref === input.ref);
    if (selection) return selection.fills ? 1 : 0;
    switch (binding.kind) {
      case bindings.each: return 1;
      case bindings.value: { let depth = 0; for (let value: JsonValue | undefined = binding.value; Array.isArray(value); value = value[0]) depth += 1; return depth; }
      case bindings.same_record: case bindings.same_as: {
        const anchor = this.byRef.get(binding.kind === bindings.same_record ? binding.anchor : binding.ref);
        const own = binding.kind === bindings.same_record ? this.levelsOf(binding.record_member, sourcesConfig.addresses.array_marker) - this.levelsOf(this.identitySources.get(binding.anchor)?.[KEYS.records] ?? "", sourcesConfig.addresses.array_marker) : 0;
        return Math.max(own, 0) + (anchor === undefined ? 0 : this.arrayDepth(anchor, seen));
      }
      default: return 0;
    }
  }

  private unplaceable(goals: ReadonlySet<string>): void {
    const marker = sourcesConfig.addresses.array_marker;
    for (const input of this.inputs) {
      if (!goals.has(input.step) || input.binding === undefined || input.state === states.fixed) continue;
      const levels: string[] = [];
      for (let at = input.member.indexOf(marker); at >= 0; at = input.member.indexOf(marker, at + marker.length)) levels.push(input.member.slice(0, at + marker.length));
      if (!levels.length) continue;
      const depth = this.arrayDepth(input);
      const unfilled = levels.find((list, level) => level >= depth && !this.inputs.some((other) => other.step === input.step && other !== input && other.member.startsWith(list) && this.arrayDepth(other) > level && this.levelsOf(other.member, marker) > level));
      if (unfilled !== undefined) this.block(input.ref, input.kind, interleave(texts.blocked_unplaceable, [unfilled]));
    }
  }

  private withoutContent(): string[] {
    const found: string[] = [];
    for (const context of this.goalContexts) {
      if (context.operation.effect !== effects.write) continue;
      for (const entry of context.loaded.document[KEYS.content] ?? []) {
        const key = ref(context.key, entry[KEYS.input]);
        const under = this.inputs.filter((input) => input.step === context.key && isUnder(input.member, entry[KEYS.input]));
        if (this.byRef.get(key)?.binding !== undefined || !under.length || under.some((input) => input.state !== states.left_out)) continue;
        found.push(key);
      }
    }
    return found;
  }

  private result(): Plan {
    const goals = new Set(this.goalSteps);
    const steps = this.ordered();
    this.unplaceable(goals);
    const sets: PlanSet[] = this.groups.map((chain) => {
      const leaf = chain.at(-1)!;
      const ancestors = chain.slice(0, -1).map((set) => set.ref);
      const outer = ancestors.at(-1);
      const relations = chain.flatMap((set) => this.relations.get(set.ref) ?? []);
      const collections = this.collections.get(leaf.ref);
      const sources = Object.fromEntries([...chain.slice(0, -1), ...this.selected.filter((set) => collections?.includes(set.ref))].flatMap((set) => set.source_ref ? [[set.ref, set.source_ref]] : []));
      const selectors = new Set([...chain.map((set) => set.source_ref ?? set.ref), ...(collections ?? [])]);
      const after = [...new Set([...selectors].flatMap((key) => goalsBefore(steps, key)))];
      const consumer = this.goalSteps.findIndex((key) => this.steps.get(key)?.repeat === leaf.ref);
      if (after.some((key) => this.goalSteps.indexOf(key) >= consumer)) this.block(leaf.ref, states.set, texts.selection_dependency_cycle);
      return {
        ref: leaf.ref, step: leaf.step, fills: leaf.fills,
        ...(outer ? { outer } : {}), ...(ancestors.length > 1 ? { ancestors } : {}),
        ...(after.length ? { after } : {}), ...(collections ? { collections } : {}),
        ...(Object.keys(sources).length ? { sources } : {}), ...(leaf.source_ref ? { source_ref: leaf.source_ref } : {}),
        ...(relations.length ? { relations } : {}),
      };
    });
    const stagedReads = readPrerequisites(steps, sets.flatMap((set) => {
      if (!set.after?.length) return [];
      const ancestors = set.ancestors ?? (set.outer ? [set.outer] : []);
      return [set.source_ref ?? set.ref, ...ancestors, ...(set.collections ?? [])].map((key) => set.sources?.[key] ?? key);
    }));
    for (const step of steps) {
      if (goals.has(step.key)) continue;
      const waited = goalsBefore(steps, step.key);
      if (waited.length && !stagedReads.has(step.key) && !this.duringRun(step, waited, goals)) this.block(step.key, step.role, interleave(texts.blocked_lookup_after_write, [step.serves ?? step.key]));
      else if (step.role === roles.lookup && step.repeat === undefined && this.inputs.some((input) => input.step === step.key && this.throughSet(input))) {
        const served = step.serves ?? step.key;
        const owner = this.byRef.get(served)?.step;
        this.block(step.key, step.role, interleave(texts.blocked_lookup_under_set, [served, owner ? this.steps.get(owner)?.repeat ?? "" : ""]));
      }
    }
    const operations = [...this.operations.values()].sort((left, right) => left.id.localeCompare(right.id));
    const rules = this.corpus.layer.rules_sha256 ?? "";
    const expressionConditions = [...this.inputs.flatMap((input) => input.binding?.kind === bindings.set ? input.binding.where : []), ...steps.flatMap((step) => step.own?.where ?? [])];
    const hasExpressions = (conditions: readonly SetCondition[]): boolean => conditions.some((condition) => condition.group !== undefined || condition.branches !== undefined || condition.coalesce !== undefined || condition.tests?.some((test) => fieldOperand(test.operand) !== undefined) || condition.child !== undefined && (condition.child.count !== undefined || condition.child.latest !== undefined || hasExpressions(condition.child.where)));
    const plan_sha256 = digestHex(canonicalJson({ ...(hasExpressions(expressionConditions) ? { expression_schema: planningConfig.expressions } : {}), goal: this.request.goal, answers: this.request.answers, operations, rules, ...(this.kinUsed ? { in_kind: this.corpus.kin.sha256 ?? "" } : {}) }));
    const optional = this.inputs.filter((input) => input.state === states.left_out && goals.has(input.step) && !this.unanswerable.has(input.ref)).map((input) => {
      const source = this.identitySources.get(input.ref);
      const fixed = this.fixedOptions.get(input.ref);
      return this.credentials.withSecretNotice({ ref: input.ref, kind: input.kind, ...(input.deprecated === undefined ? {} : { deprecated: deprecationView(input.deprecated) }), ...(source === undefined ? {} : { match: matchNames(source) }), ...(fixed === undefined ? {} : { ...fixed.view, ...(fixed.meanings === undefined ? {} : { meanings: namesOf(fixed.meanings) }), ...(fixed.instruction === undefined ? {} : { instruction: fixed.instruction }) }) });
    });
    const proposed = this.proposals.filter((entry) => {
      const binding = this.byRef.get(entry.ref)?.binding;
      return binding?.kind === bindings.hand_over || binding?.kind === bindings.set && this.steps.get(binding.step)?.held === entry.step;
    });
    const lists = this.referencedLists();
    const expand = this.request.expand;
    return Object.freeze({
      proposed: Object.freeze(proposed), optional: Object.freeze(optional), lists: Object.freeze(lists),
      ...(expand === undefined ? {} : { expanded: Object.freeze(expandedRows(lists, this.childRows, expand)) }), read_conditions: Object.freeze([...this.readConditions]), written_lists: Object.freeze(this.writtenLists.map((entry) => this.credentials.withSecretNotice(entry))), without_content: Object.freeze(this.withoutContent()),
      goal: this.request.goal, answers: this.request.answers, steps, inputs: Object.freeze([...this.inputs]), questions: Object.freeze(this.questions.map((question) => this.credentials.questionWithSecretNotice(question))), blocked: Object.freeze(this.blocked.map((entry) => this.credentials.withSecretNotice(entry))),
      secret_inputs: Object.freeze(this.credentials.secretInputsForPlan()),
      ...(sets.length ? { set: { ...sets[0]!, ...(this.once.length ? { once: this.once } : {}) } } : {}),
      ...(sets.length > 1 ? { sets } : {}),
      follow_ups: this.followUps(),
      operations, rules_sha256: rules, runnable: this.questions.length === 0 && this.blocked.length === 0, plan_sha256,
    });
  }
}

function name(condition: ListCondition): string {
  return memberName(condition[KEYS.member]);
}

export function readPrerequisites(steps: readonly PlanStep[], roots: readonly string[]): ReadonlySet<string> {
  const byKey = new Map(steps.map((step) => [step.key, step]));
  const reads = new Set<string>();
  const visit = (key: string): void => {
    const step = byKey.get(key);
    if (!step || step.role === roles.goal || reads.has(key)) return;
    reads.add(key);
    for (const before of step.after) visit(before);
  };
  for (const root of roots) visit(root);
  return reads;
}

export function goalsBefore(steps: readonly PlanStep[], key: string): string[] {
  const found = new Set<string>();
  const seen = new Set<string>();
  const visit = (current: string): void => {
    if (seen.has(current)) return;
    seen.add(current);
    for (const before of steps.find((step) => step.key === current)?.after ?? []) {
      if (steps.find((step) => step.key === before)?.role === roles.goal) found.add(before);
      else visit(before);
    }
  };
  visit(key);
  return [...found];
}

export function buildPlan(corpus: PlanningCorpus, request: PlanRequest): Promise<Plan> {
  return new Planner(corpus, request).build();
}
