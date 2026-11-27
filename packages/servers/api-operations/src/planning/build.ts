import { KEYS, catalogConfig, compareModes, digestHex, interleave, isChildList, isGapResource, isIdentitySource, isLoaded, isObject, isUnder, memberName, pattern, readPath, requestAddress, requestsConfig, secretGuidance, secretInputsNotice, shortMember, slotKeyOf, slotKeysWithin, sourcesConfig, type ChildList, type Choice, type FixedSource, type IdentitySource, type JsonObject, type JsonValue, type ListCondition, type ListEntry, type LoadedValueSource, type Lookup, type MatchFilter, type RecordRules, type RuntimeSource, type SameRecordSource, type ValueMember } from "@spotultra/server-core";
import { absenceRules, appliedModes, bindings, choiceApplies, choiceRules, effects, manyFills, ownerships, provenances, questionKinds, readerKinds, roles, states, valueKinds, wholeSet } from "./codes.js";
import { planningConfig } from "./config.js";
import { scopeDisagreement } from "./scopes.js";
import { formInvalid, fragmentNotStated, notStated, requireSaid } from "./request.js";
import {
  PlanRefusal, type Answer, type Binding, type Blocked, type FollowUp, type InputState, type Plan, type PlanInput, type PlanKin, type PlannedOperation, type PlanningCorpus, type PlanningForm,
  type OwnList, type PlanningOperation, type PlanRequest, type ReadConditions, type WrittenList, type PlanStep, type ProposedBinding, type Provenance, type Question, type SelectSpec, type SetCondition, type StepRole, type UnlistedProbe,
} from "./types.js";
import { typedMatch, excludesValues, formsFor, fragmentOperatorsFor, operatorsFor, parseAbsent, parseChild, parseFragment, parseTests, parseValues, takesOperators, valueOperatorsFor } from "./where.js";
import { fittingValues, likelyValues, mapAllowedValue, namesOf, sameWritten, standing, statedAs, statedIn, type ValueNames } from "./words.js";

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

interface StepContext {
  readonly key: string;
  readonly operation: PlanningOperation;
  readonly loaded: LoadedValueSource;
  readonly form: PlanningForm;
  readonly goalIndex?: number;
  readonly bound: ReadonlyMap<string, Binding>;
  readonly consumer?: string;
  readonly depth: number;
}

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
  after: Set<string>;
}

interface PlannedSet {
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
}

export function enclosingAddress(address: string, separator: string): string {
  const end = address.lastIndexOf(separator);
  return end < 0 ? "" : address.slice(0, end + separator.length);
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

function ref(...parts: string[]): string {
  return parts.join(refs.separator);
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical((value as Record<string, unknown>)[key])]));
  return value;
}

function refuse(entry: { readonly code: string; readonly parts: readonly string[] }, values: readonly string[]): never {
  throw new PlanRefusal(entry.code, interleave(entry.parts, values));
}

function listLabel(source: { readonly collection: string; readonly operation: string }): string {
  return interleave(texts.list_label, [source[KEYS.collection], source[KEYS.operation]]);
}

function filterText(filter: MatchFilter, source: IdentitySource, match: Readonly<Record<string, JsonValue>> | undefined): string | undefined {
  const pairs = Object.entries(match ?? {});
  if (!pairs.length || pairs.some(([, value]) => typeof value !== "string")) return undefined;
  return pairs.map(([member, value]) => shortMember(source[KEYS.records], member) + filter[KEYS.between] + filter[KEYS.escape].reduce((text, entry) => text.split(entry[KEYS.text]).join(entry[KEYS.as]), value as string) + filter[KEYS.after]).join(filter[KEYS.join]);
}

function matchNames(source: IdentitySource): string[] {
  return source[KEYS.match_on].map((entry) => shortMember(source[KEYS.records], entry));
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
  private readonly conditionMatches = new Map<string, SelectSpec>();
  private readonly identitySources = new Map<string, IdentitySource>();
  private readonly handOverContexts: { readonly consumer: string; readonly producer: string; readonly context: readonly { readonly input: string; readonly from_producer: string }[] }[] = [];
  private readonly producerContexts: { readonly consumer: string; readonly producer: string; readonly context: readonly { readonly input: string; readonly from?: string }[] }[] = [];
  private set?: PlannedSet;
  private outer?: PlannedSet;
  private once: readonly string[] = [];
  private readonly proposals: ProposedBinding[] = [];
  private readonly dormantChoices = new Set<string>();
  private readonly unanswerable = new Set<string>();
  private readonly secrets = new Map<string, string>();
  private readonly secretChoices = new Map<string, readonly string[]>();
  private readonly unfiltered = new Map<string, string[]>();
  private kinUsed = false;
  private readonly lists = new Map<string, JsonObject>();
  private readonly fixedOptions = new Map<string, { readonly values: readonly JsonValue[]; readonly meanings?: ValueNames; readonly instruction?: string }>();

  private readonly given: Record<string, Answer>;
  private readonly writtenLists: WrittenList[] = [];
  private readonly goalContexts: StepContext[] = [];
  private plannedContexts: readonly StepContext[] = [];

  constructor(private readonly corpus: PlanningCorpus, private readonly request: PlanRequest) {
    this.given = { ...request.answers };
  }

  private sqlTokenSiblings(context: StepContext): void {
    for (const member of context.loaded.document[KEYS.members]) {
      const fill = context.form.sqlToken?.(member[KEYS.member]);
      if (fill === undefined) continue;
      const key = ref(context.key, member[KEYS.member]);
      const given = Object.hasOwn(this.given, key) ? this.given[key]! : undefined;
      if (given === undefined) continue;
      const marker = sourcesConfig.addresses.array_marker + sourcesConfig.addresses.member_separator;
      const at = member[KEYS.member].lastIndexOf(marker);
      const scope = at < 0 ? member[KEYS.member].slice(0, member[KEYS.member].indexOf(sourcesConfig.addresses.separator) + sourcesConfig.addresses.separator.length) : member[KEYS.member].slice(0, at + marker.length);
      const filled = (given.per_element === true && Array.isArray(given.value) ? given.value : [given.value]).map((value) => value === fill.marker);
      const siblingAt = (name: string, index: number): boolean => {
        const sibling = Object.hasOwn(this.given, ref(context.key, scope + name)) ? this.given[ref(context.key, scope + name)]! : undefined;
        if (sibling === undefined) return false;
        const values = sibling.per_element === true && Array.isArray(sibling.value) ? sibling.value : [sibling.value];
        return values[index] !== undefined && values[index] !== null;
      };
      filled.forEach((isFilled, index) => {
        if (!isFilled) return;
        for (const name of fill.absent ?? []) if (siblingAt(name, index)) formInvalid(ref(context.key, scope + name), interleave(reasons.sql_token_absent, [name]), { violations: [{ ref: ref(context.key, scope + name), code: errors.sql_token_condition_code }] });
        for (const name of fill.present ?? []) if (!siblingAt(name, index)) formInvalid(ref(context.key, scope + name), interleave(reasons.sql_token_present, [name]), { violations: [{ ref: ref(context.key, scope + name), code: errors.sql_token_condition_code }] });
      });
    }
  }

  private sqlTokenSets(context: StepContext, presets: Map<string, { value: JsonValue; answer?: Answer }>): void {
    for (const member of context.loaded.document[KEYS.members]) {
      const fill = context.form.sqlToken?.(member[KEYS.member]);
      const address = requestAddress(member[KEYS.member]);
      if (fill?.sets === undefined || address === undefined || member[KEYS.member].includes(sourcesConfig.addresses.array_marker)) continue;
      const key = ref(context.key, member[KEYS.member]);
      if (!Object.hasOwn(this.given, key) || this.given[key]!.value !== fill.marker) continue;
      for (const set of fill.sets) {
        const target = address.section + sourcesConfig.addresses.separator + set.member;
        const stated = Object.hasOwn(this.given, ref(context.key, target)) ? this.given[ref(context.key, target)] : undefined;
        if (stated !== undefined && stated.value !== set.value) formInvalid(ref(context.key, target), interleave(reasons.sql_token_condition, [String(set.value)]), { violations: [{ ref: ref(context.key, target), code: errors.sql_token_condition_code }] });
        if (stated === undefined) presets.set(target, { value: set.value });
      }
    }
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

  private why(context: StepContext): string {
    if (context.consumer === undefined) return interleave(texts.why_goal, [context.operation.id, context.operation.name]);
    return interleave(texts.why_supplier, [context.operation.id, context.operation.name, context.consumer]);
  }

  private label(context: StepContext, member: string): string {
    const path = requestAddress(member)?.path ?? memberName(member);
    return interleave(texts.input_label, [path.length ? path : texts.whole_body_label, context.operation.name]);
  }

  private base(context: StepContext, member: ValueMember, required: boolean, state: InputState, extra: Partial<PlanInput> = {}): PlanInput {
    return { ref: ref(context.key, member[KEYS.member]), step: context.key, member: member[KEYS.member], kind: member[KEYS.kind], required, state, ...extra };
  }

  private async loaded(id: string): Promise<{ operation: PlanningOperation; loaded: LoadedValueSource; form: PlanningForm } | string> {
    const operation = this.corpus.operation(id);
    const entry = this.corpus.valueSource(id);
    if (operation === undefined) return id;
    if (operation.retired !== undefined) throw new PlanRefusal(catalogConfig.retired.code, operation.retired, { operation: id });
    if (!isLoaded(entry)) return entry?.problem ?? id;
    const form = await this.corpus.form(id);
    const disagreement = scopeDisagreement(entry.document[KEYS.choices] ?? [], form);
    if (disagreement !== undefined) return disagreement;
    this.operations.set(id, { id, contract_sha256: operation.contract_sha256, value_source_sha256: entry.sha256 });
    return { operation, loaded: entry, form };
  }

  private addStep(step: MutableStep): void {
    if (this.steps.size >= limits.max_steps) throw new PlanRefusal(errors.plan_too_large.code, errors.plan_too_large.message);
    this.steps.set(step.key, step);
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
      const found = await this.loaded(id);
      if (typeof found === "string") refuse(errors.goal_operation_unplannable, [id, found]);
      const key = refs.goal_prefix + String(index + 1);
      contexts.push({ key, operation: found.operation, loaded: found.loaded, form: found.form, goalIndex: index, bound: new Map(), depth: 0 });
    }
    this.plannedContexts = contexts;
    let previous: string | undefined;
    for (const context of contexts) {
      this.addStep({ key: context.key, operation: context.operation.id, name: context.operation.name, effect: context.operation.effect, role: roles.goal, after: new Set(previous === undefined ? [] : [previous]) });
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
    const unknown = Object.keys(this.request.answers).find((key) => !this.used.has(key));
    if (unknown !== undefined) refuse(errors.ref_unknown, [unknown]);
    return this.result();
  }

  private choiceStatus(context: StepContext, presets: Map<string, { value: JsonValue; answer?: Answer }>): Map<string, ChoiceStatus> {
    const status = new Map<string, ChoiceStatus>();
    const answered = (member: string): boolean => Object.hasOwn(this.given, ref(context.key, member)) || context.bound.has(member);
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
      const discriminatorAnswered = discriminator !== undefined && answered(discriminator[KEYS.member]);
      const active = choice[KEYS.applies] === choiceApplies.always || branchAnswer !== undefined || discriminatorAnswered || all.some(answered);
      if (!active) { this.dormantChoices.add(ref(context.key, choice[KEYS.at])); for (const member of all) mark(member, "not_chosen"); continue; }
      const chosen = new Set<number>();
      if (branchAnswer !== undefined) {
        const said = requireSaid(branchAnswer, choiceRef);
        const index = this.branchIndex(choice, branchAnswer.branch ?? null);
        const stated = statedIn(branchAnswer.branch ?? null, said);
        if (index < 0 || !stated) {
          const kinds = choice[KEYS.branches].map((branch) => branch[KEYS.name] ?? branch[KEYS.value] ?? null);
          for (const member of all) mark(member, "awaiting");
          if (discriminator !== undefined) mark(discriminator[KEYS.member], "awaiting");
          this.questions.push({
            ref: choiceRef, kind: questionKinds.choice, ask: interleave(texts.choice_ask, [this.label(context, choice[KEYS.at])]), why: this.why(context),
            answer_forms: { branch: choice[KEYS.branches].map((branch) => ({ ...(branch[KEYS.name] === undefined ? {} : { name: branch[KEYS.name] }), ...(branch[KEYS.value] === undefined ? {} : { value: branch[KEYS.value] }), members: [...branch[KEYS.members]], required: [...branch[KEYS.required]] })), clarify: this.clarify(this.label(context, choice[KEYS.at]), [branchAnswer.branch ?? null], said, kinds, undefined, stated ? "fits_none" : "not_stated").clarify as JsonObject },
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
        choice[KEYS.branches].forEach((branch, index) => { if (branch[KEYS.members].some(answered)) chosen.add(index); });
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
          ref: choiceRef, kind: questionKinds.choice, ask: interleave(texts.choice_ask, [this.label(context, choice[KEYS.at])]), why: this.why(context),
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

  private branchNames(choice: Choice): string {
    return choice[KEYS.branches].map((branch) => String(branch[KEYS.name] ?? branch[KEYS.value])).join(texts.list_separator);
  }

  private secretInputs(context: StepContext): void {
    const found = context.loaded.document[KEYS.members].flatMap((member) => {
      const when = context.form.secretInput?.(member[KEYS.member]);
      return when === undefined ? [] : [{ member: member[KEYS.member], key: ref(context.key, member[KEYS.member]), when }];
    });
    for (const entry of found) this.secrets.set(entry.key, entry.when);
    for (const choice of context.loaded.document[KEYS.choices] ?? []) {
      const opened = found.filter((entry) => choice[KEYS.branches].some((branch) => branch[KEYS.members].some((member) => isUnder(entry.member, member)))).map((entry) => entry.key);
      if (!opened.length) continue;
      const selectedBy = choice[KEYS.selected_by];
      const asked = [ref(context.key, refs.choice_marker + choice[KEYS.at]), ...(typeof selectedBy === "object" ? [ref(context.key, selectedBy[KEYS.member])] : [])];
      for (const key of asked) this.secretChoices.set(key, [...new Set([...this.secretChoices.get(key) ?? [], ...opened])]);
    }
  }

  private secretNotice(key: string): JsonObject {
    const opened = this.secretChoices.get(key) ?? [];
    const concerned = [...this.secrets].filter(([secret]) => isUnder(secret, key) || opened.includes(secret)).map(([secret, when]) => ({ key: secret, when }));
    return secretInputsNotice(concerned, requestsConfig.secrets.reply.ref);
  }

  private withSecretNotice<T extends { readonly ref: string }>(entry: T): T {
    return { ...entry, ...this.secretNotice(entry.ref) };
  }

  private questionWithSecretNotice(question: Question): Question {
    const { ref: key, kind, ask, why, ...rest } = question;
    return { ref: key, kind, ask, why, ...this.secretNotice(key), ...rest };
  }

  private async members(context: StepContext): Promise<void> {
    if (context.depth > limits.max_depth) throw new PlanRefusal(errors.plan_too_large.code, errors.plan_too_large.message);
    this.secretInputs(context);
    if (context.goalIndex !== undefined) { this.goalContexts.push(context); this.elementLists(context); }
    const presets = new Map<string, { value: JsonValue; answer?: Answer }>();
    const choices = this.choiceStatus(context, presets);
    const supplier = context.consumer !== undefined;
    const carried = this.content(context, choices, presets);
    this.sqlTokenSets(context, presets);
    this.sqlTokenSiblings(context);
    for (const member of context.loaded.document[KEYS.members]) {
      const key = ref(context.key, member[KEYS.member]);
      if (Object.hasOwn(this.given, key)) this.secretAnswer(context.form, member[KEYS.member], key, this.given[key]!);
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
        this.record(this.base(context, member, required, states.stated, { binding: { kind: bindings.value, value: preset.value }, from: preset.answer.from, ...(preset.answer.said === undefined ? {} : { said: preset.answer.said }) }));
        continue;
      }
      const slot = slotKeyOf(member[KEYS.member], context.form.slot_keys);
      const serverSlot = slot === undefined ? slotKeyOf(member[KEYS.member], context.form.server_keys) : undefined;
      if (slot === undefined && slotKeysWithin(member[KEYS.member], context.form.slot_keys).length === 0) {
        if (this.answer(key) !== undefined) formInvalid(key, reasons.not_answerable);
        if (serverSlot !== undefined) { this.record(this.base(context, member, required, states.fixed)); continue; }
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
      if (member[KEYS.member].slice(at + marker.length).includes(refs.array_marker) || !writable.includes(member[KEYS.kind])) { mixed.add(list); continue; }
      written.set(list, [...written.get(list) ?? [], member]);
    }
    for (const list of mixed) written.delete(list);
    const short = (list: string, member: ValueMember): string => member[KEYS.member].slice(list.length + marker.length);
    for (const [list, members] of written) {
      const key = ref(context.key, list);
      const files = members.filter((member) => this.takesFile(context, member));
      const answer = Object.hasOwn(this.request.answers, key) ? this.request.answers[key] : undefined;
      if (answer === undefined) {
        this.writtenLists.push({ ref: key, members: members.map((member) => short(list, member)), ...(files.length ? { files: files.map((member) => short(list, member)) } : {}) });
        continue;
      }
      this.used.add(key);
      const said = requireSaid(answer, key);
      if (answer.elements === undefined || answer.from !== provenances.person) formInvalid(key, reasons.elements_not_list + [...written.keys()].join(texts.list_separator));
      const names = members.map((member) => short(list, member));
      const top = new Set([...names, ...names.map((name) => name.split(refs.member_separator)[0]!)]);
      for (const element of answer.elements) if (!Object.keys(element).every((name) => top.has(name))) formInvalid(key, reasons.elements_members + names.join(texts.list_separator));
      for (const member of members) {
        const values = answer.elements.map((element) => (Object.hasOwn(element, short(list, member)) ? element[short(list, member)] : readPath(element, short(list, member).split(refs.member_separator))) as JsonValue | undefined);
        if (values.every((value) => value === undefined)) continue;
        const paths = values.map((value) => isObject(value) && Object.keys(value).length === 1 && typeof value[refs.file_key] === "string" ? value[refs.file_key] as string : undefined);
        const leaf = ref(context.key, member[KEYS.member]);
        if (paths.some((path) => path !== undefined)) {
          if (!paths.every((path) => path !== undefined) || !files.includes(member)) formInvalid(key, reasons.elements_file + files.map((entry) => short(list, entry)).join(texts.list_separator));
          this.given[leaf] = { from: answer.from, said, files: paths as string[] };
          continue;
        }
        this.given[leaf] = { from: answer.from, said, value: values.map((value) => value ?? null), per_element: true };
      }
    }
    const records = new Set(context.loaded.document[KEYS.members].filter((member) => member[KEYS.kind] === valueKinds.identity && member[KEYS.many] !== undefined).map((member) => ref(context.key, member[KEYS.member])));
    const unknown = Object.entries(this.request.answers).find(([key, answer]) => answer.elements !== undefined && !records.has(key) && key.startsWith(context.key + refs.separator) && !this.used.has(key) && !key.slice(context.key.length + refs.separator.length).includes(refs.separator));
    if (unknown !== undefined) formInvalid(unknown[0], reasons.elements_not_list + [...written.keys()].join(texts.list_separator));
  }

  private requiredGroups(context: StepContext): void {
    const marker = sourcesConfig.addresses.array_marker;
    const given = (member: string): boolean => {
      const input = this.byRef.get(ref(context.key, member));
      return input !== undefined && input.state !== states.left_out && input.state !== states.not_chosen;
    };
    const members = context.loaded.document[KEYS.members].map((member) => member[KEYS.member]);
    for (const group of context.form.required_groups ?? []) {
      const under = members.filter((member) => isUnder(member, group.address));
      if (this.inputs.some((input) => input.step === context.key && input.state !== states.left_out && input.state !== states.not_chosen && (isUnder(group.address, input.member) || isUnder(input.member, group.address)))) continue;
      const at = group.address.lastIndexOf(marker);
      const enclosing = enclosingAddress(group.address, sourcesConfig.addresses.member_separator);
      const parent = !group.always ? enclosing : at < 0 ? undefined : group.address.slice(0, at + marker.length);
      const needed = parent === undefined ? group.always : parent.length > 0 && members.some((member) => member.startsWith(parent) && given(member));
      if (!needed) continue;
      const key = ref(context.key, refs.required_marker + group.address);
      const label = this.label(context, group.address);
      if (!under.length) { this.block(key, contentKind, interleave(texts.blocked_required_group, [label])); continue; }
      this.questions.push({ ref: key, kind: questionKinds.choice, ask: interleave(texts.required_group_ask, [label]), why: this.why(context), answer_forms: { one_of: under.map((member) => ref(context.key, member)) } });
    }
  }

  private content(context: StepContext, choices: ReadonlyMap<string, ChoiceStatus>, presets: ReadonlyMap<string, unknown>): ReadonlySet<string> {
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
    return interleave(texts.goal_not_tied_content, [reads.map((id) => interleave(texts.list_label, [this.corpus.operation(id)?.name ?? id, id])).join(texts.list_separator)]);
  }

  private earlierProducer(context: StepContext, operations: readonly string[]): string[] {
    if (context.goalIndex === undefined) return [];
    return this.goalSteps.slice(0, context.goalIndex).filter((key) => operations.includes(this.steps.get(key)!.operation));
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
    const answer = this.answer(key);
    if (answer === undefined) {
      const usable = (source[KEYS.handed_over_by] ?? []).filter((entry) => (entry[KEYS.unbound] ?? []).length === 0);
      const unopened = !required && (context.loaded.document[KEYS.choices] ?? []).some((choice) => this.dormantChoices.has(ref(context.key, choice[KEYS.at])) && isUnder(member[KEYS.member], choice[KEYS.at]));
      const producers = this.feedsContent(context) || unopened ? [] : this.earlierProducer(context, usable.map((entry) => entry[KEYS.operation]));
      if (producers.length === 1) {
        const step = producers[0]!;
        const handOver = usable.find((entry) => entry[KEYS.operation] === this.steps.get(step)!.operation)!;
        this.record(this.base(context, member, required, states.supplied_by_step, { binding: { kind: bindings.hand_over, step, returns: handOver[KEYS.returns], ...(handOver[KEYS.state] === undefined ? {} : { state: handOver[KEYS.state] }) } }));
        const handOverContext = handOver[KEYS.context];
        if (handOverContext !== undefined) this.handOverContexts.push({ consumer: context.key, producer: step, context: handOverContext });
        this.proposals.push({ ref: key, step, returns: handOver[KEYS.returns], list: source[KEYS.collection], override: { match: source[KEYS.match_on].map((entry) => shortMember(source[KEYS.records], entry)), id: shortMember(source[KEYS.records], source[KEYS.identity]) } });
        return;
      }
      if (producers.length > 1) {
        this.record(this.base(context, member, required, states.blocked));
        this.block(key, member[KEYS.kind], interleave(texts.blocked_hand_over, [producers.join(texts.list_separator)]));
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
      this.questions.push(await this.identityQuestion(context, member, source));
      return;
    }
    const provenance = this.provenance(answer);
    if (answer.same_as !== undefined) {
      requireSaid(answer, key);
      this.sameAs.push({ ref: key, target: answer.same_as });
      this.record(this.base(context, member, required, states.same_as, { binding: { kind: bindings.same_as, ref: answer.same_as }, ...provenance }));
      return;
    }
    if (answer.set !== undefined) {
      requireSaid(answer, key);
      if (context.goalIndex === undefined) refuse(errors.set_not_goal, [key]);
      if (this.set !== undefined && (this.outer !== undefined || this.set.source === undefined)) refuse(errors.second_set, [key]);
      if (answer.set !== wholeSet && !("where" in answer.set)) formInvalid(key, reasons.set_not_allowed);
      if (member[KEYS.many]?.[KEYS.fill] === manyFills.named) formInvalid(key, reasons.named_only);
      const list = await this.listOf(source);
      this.deferred.push({ ref: key, consumer: context.key, depth: context.depth, kind: member[KEYS.kind], source, role: roles.selection });
      const where = answer.set === wholeSet ? [] : await this.conditions(key, list?.[KEYS.conditions] ?? [], list, answer.set.where, requireSaid(answer, key), context.depth, false);
      const chosen: PlannedSet = { ref: key, step: context.key, fills: member[KEYS.many] !== undefined, source, ...(list === undefined ? {} : { list }) };
      if (this.set === undefined) this.set = chosen;
      else this.outer = chosen;
      this.record(this.base(context, member, required, states.set, { binding: { kind: bindings.set, step: key, where }, ...provenance }));
      return;
    }
    const single = answer.match !== undefined || answer.id !== undefined || answer.token !== undefined;
    const each = answer.each ?? (member[KEYS.many] === undefined ? undefined : answer.elements !== undefined ? answer.elements.map((element) => this.elementAnswer(key, element, answer)) : single && !member[KEYS.member].includes(sourcesConfig.addresses.array_marker) ? [answer] : undefined);
    if (each !== undefined) {
      if (member[KEYS.many] === undefined) formInvalid(key, reasons.each_not_allowed);
      const elements = each.map((element) => this.selectSpec(key, element, source));
      this.record(this.base(context, member, required, states.each, { binding: { kind: bindings.each, elements }, ...provenance }));
      this.deferred.push({ ref: key, consumer: context.key, depth: context.depth, kind: member[KEYS.kind], source, role: roles.lookup });
      return;
    }
    if (answer.match === undefined && answer.id === undefined && answer.token === undefined) formInvalid(key, reasons.identity_forms);
    const spec = this.selectSpec(key, answer, source);
    this.record(this.base(context, member, required, states.stated, { binding: { kind: bindings.select, ...spec }, ...provenance }));
    if (answer.token === undefined) this.deferred.push({ ref: key, consumer: context.key, depth: context.depth, kind: member[KEYS.kind], source, role: roles.lookup });
  }

  private elementAnswer(key: string, element: Readonly<Record<string, JsonValue>>, answer: Answer): Answer {
    const forms = Object.keys(element);
    const form = forms.length === 1 ? forms[0] : undefined;
    const shared = { from: answer.from, ...(answer.said === undefined ? {} : { said: answer.said }) };
    if (form === refs.element_forms.match && isObject(element[form]) && Object.keys(element[form]).length > 0) return { ...shared, match: element[form] as Readonly<Record<string, JsonValue>> };
    if ((form === refs.element_forms.id || form === refs.element_forms.token) && typeof element[form] === "string" && element[form].length > 0) return { ...shared, [form]: element[form] };
    return formInvalid(key, reasons.identity_forms);
  }

  private provenance(answer: Answer): { readonly from: Provenance; readonly said?: string } {
    return { from: answer.from, ...(answer.said === undefined ? {} : { said: answer.said }) };
  }

  private selectSpec(key: string, answer: Answer, source: IdentitySource): SelectSpec {
    if (answer.token !== undefined) {
      if (answer.from === provenances.client) formInvalid(key, reasons.token_form);
      return { step: key, token: answer.token };
    }
    const said = requireSaid(answer, key);
    if (answer.id !== undefined) {
      if (!statedIn(answer.id, said)) notStated(key);
      return { step: key, id: answer.id };
    }
    const allowed = new Map<string, string>();
    for (const entry of source[KEYS.match_on]) allowed.set(shortMember(source[KEYS.records], entry), entry);
    for (const entry of source[KEYS.select_by] ?? []) allowed.set(shortMember(source[KEYS.records], entry[KEYS.member]), entry[KEYS.member]);
    const supplier = this.corpus.valueSource(source[KEYS.operation]);
    const typed = typedMatch(isLoaded(supplier) ? supplier.document[KEYS.lists]?.find((list) => list[KEYS.records] === source[KEYS.records])?.[KEYS.conditions] ?? [] : [], source[KEYS.records]);
    const unchecked = new Set(typed.filter((entry) => entry.compare !== compareModes.fixed_values).map((entry) => entry.member));
    for (const entry of typed) if (!allowed.has(shortMember(source[KEYS.records], entry.member))) allowed.set(shortMember(source[KEYS.records], entry.member), entry.member);
    const match: Record<string, JsonValue> = {};
    for (const [name, value] of Object.entries(answer.match ?? {})) {
      const full = allowed.get(name);
      if (full === undefined) formInvalid(key, reasons.match_members + [...allowed.keys()].join(texts.list_separator));
      if (unchecked.has(full) ? isObject(value) || Array.isArray(value) : !statedIn(value, said)) notStated(key);
      match[full] = value;
    }
    return { step: key, match };
  }

  private async ownList(context: StepContext, list: ListEntry): Promise<void> {
    const key = ref(context.key, refs.own_list);
    const identity = list[KEYS.records] + refs.own_member_separator + refs.own_identity;
    const source: IdentitySource = { [KEYS.operation]: context.operation.id, [KEYS.collection]: context.operation.path, [KEYS.scope]: list[KEYS.scope], [KEYS.records]: list[KEYS.records], [KEYS.identity]: identity, [KEYS.name]: list[KEYS.show][0] ?? null, [KEYS.match_on]: [], [KEYS.paging]: list[KEYS.paging] };
    const listed = await this.listConditions(source, list);
    const answer = this.answer(key);
    if (answer === undefined) { this.readConditions.push({ ref: key, step: context.key, conditions_in: listed, says: texts.read_conditions_says }); return; }
    const said = requireSaid(answer, key);
    if (answer.set === undefined || answer.from !== provenances.person || answer.set !== wholeSet && !("where" in answer.set)) formInvalid(key, reasons.own_list_form);
    const stated = answer.set === wholeSet ? [] : await this.conditions(key, list[KEYS.conditions], list, answer.set.where, said, context.depth, false, context.key);
    const where = stated.map(({ filter: _filter, ...condition }) => ({ ...condition, applied: appliedModes["after-reading"] }));
    this.steps.get(context.key)!.own = { source, list, where };
  }

  private clarify(label: string, given: readonly JsonValue[], said: string, allowed: readonly JsonValue[], meanings: ValueNames | undefined, reason: "not_stated" | "fits_several" | "fits_none"): JsonObject {
    const likely = likelyValues(said, given, allowed, meanings);
    const values = [...likely, ...allowed.filter((value) => !likely.includes(value))];
    const named = (value: JsonValue): string => { const names = meanings !== undefined && Object.hasOwn(meanings, String(value)) ? meanings[String(value)]! : []; return names.length ? interleave(texts.allowed_named, [String(value), names.join(texts.name_separator)]) : String(value); };
    const offered = (likely.length ? likely : values).slice(0, limits.clarify.max_asked);
    const choices = offered.length > 1 ? offered.slice(0, -1).map(named).join(texts.clarify_choice_joiner) + texts.clarify_last_joiner + named(offered.at(-1)!) : offered.map(named).join("");
    const other = values.length > offered.length ? interleave(texts.clarify_other, [String(values.length)]) : "";
    const kept = meanings === undefined ? [] : Object.entries(meanings).filter(([value]) => allowed.some((candidate) => String(candidate) === value));
    return {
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

  private async listOf(source: IdentitySource): Promise<ListEntry | undefined> {
    const entry = this.corpus.valueSource(source[KEYS.operation]);
    return isLoaded(entry) ? entry.document[KEYS.lists]?.find((list) => list[KEYS.records] === source[KEYS.records]) : undefined;
  }

  private async allowedValues(source: { readonly enum_ref?: number; readonly values?: readonly JsonValue[] }): Promise<readonly JsonValue[]> {
    const values = source[KEYS.values];
    if (values !== undefined) return values;
    const enumRef = source[KEYS.enum_ref];
    if (enumRef !== undefined) return this.corpus.enumValues(enumRef);
    return [];
  }

  private async conditions(setRef: string, offered: readonly ListCondition[], list: ListEntry | undefined, where: Readonly<Record<string, JsonValue>>, said: string, depth: number, child: boolean, consumer?: string): Promise<SetCondition[]> {
    const available = new Map(offered.map((condition) => [conditionKey(list!, condition), condition]));
    const result: SetCondition[] = [];
    for (const [name, raw] of Object.entries(where)) {
      const condition = available.get(name);
      if (condition === undefined) formInvalid(setRef, reasons.where_members + [...available.keys()].join(texts.list_separator));
      const conditionRef = ref(setRef, refs.where_marker + name);
      result.push(await this.condition(setRef, conditionRef, condition, raw, said, depth, child, false, { list: list!, offered, where, ...(consumer === undefined ? {} : { consumer }) }));
    }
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

  private async condition(setRef: string, conditionRef: string, condition: ListCondition, raw: JsonValue, said: string, depth: number, child: boolean, element: boolean, beside: Beside): Promise<SetCondition> {
    const sent = { member: condition[KEYS.member], compare: condition[KEYS.compare], applied: condition[KEYS.applied], ref: conditionRef, ...(condition[KEYS.filter] === undefined ? {} : { filter: condition[KEYS.filter] }) };
    const read = { member: condition[KEYS.member], compare: condition[KEYS.compare], applied: appliedModes["after-reading"], ref: conditionRef };
    const base = element ? read : sent;
    const childList = condition[KEYS.child];
    if (childList !== undefined) return this.childCondition(beside.consumer ?? setRef, conditionRef, base, childList, raw, said, depth);
    const override = this.answer(conditionRef);
    if (override?.token !== undefined) {
      if (override.from === provenances.client) formInvalid(conditionRef, reasons.token_form);
      const declared = condition[KEYS.resource];
      const listed = declared !== undefined && !isGapResource(declared) ? declared : undefined;
      if (condition[KEYS.compare] !== compareModes.identity || listed === undefined) formInvalid(conditionRef, reasons.token_no_list);
      if (perRecord(condition)) formInvalid(conditionRef, reasons.token_per_record);
      return { ...base, token: override.token, resource_step: conditionRef, resource_operation: listed[KEYS.operation] };
    }
    const given = override?.value ?? raw;
    const givenSaid = override === undefined ? said : requireSaid(override, conditionRef);
    if (takesOperators(condition[KEYS.compare])) return { ...base, ...parseTests(given, conditionRef, condition[KEYS.compare]) };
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
      for (const [index, value] of several.values.entries()) of.push(await this.condition(setRef, ref(conditionRef, refs.element_marker + String(index)), condition, value, givenSaid, depth, child, true, beside));
      return { ...read, alternatives: { operator: several.operator, of } };
    }
    const fragment = fragmentOperators(condition).length ? parseFragment(given, conditionRef, condition[KEYS.compare]) : undefined;
    if (fragment !== undefined) {
      const stands = fragment.tests!.map((test) => typeof test.operand === "string" ? standing(test.operand, givenSaid) : "absent");
      if (stands.includes("absent")) notStated(conditionRef);
      if (stands.includes("inside")) fragmentNotStated(conditionRef);
      return { ...base, ...fragment };
    }
    if (isObject(given) && fragmentOperatorsFor(condition[KEYS.compare]).length) formInvalid(conditionRef, reasons.where_whole);
    if (isObject(given) && condition[KEYS.compare] !== compareModes.identity) formInvalid(conditionRef, reasons.where_value + formsFor(condition[KEYS.compare]).join(texts.list_separator));
    if (condition[KEYS.compare] === compareModes.fixed_values) {
      const allowed = await this.allowedValues(condition);
      const mapped = mapAllowedValue(given, allowed, condition[KEYS.meanings]);
      const stated = statedAs(given, givenSaid, mapped, condition[KEYS.meanings]);
      if (!stated || mapped === undefined) {
        const reason = !stated ? "not_stated" : fittingValues(given, allowed, condition[KEYS.meanings]).length > 1 ? "fits_several" : "fits_none";
        this.questions.push({ ref: conditionRef, kind: questionKinds.condition, ask: interleave(texts.condition_ask, [name(condition)]), why: interleave(texts.clarify_reasons[reason], [JSON.stringify(given)]), answer_forms: this.clarify(name(condition), [given], givenSaid, allowed, condition[KEYS.meanings], reason) });
        return base;
      }
      return { ...base, value: mapped, ...(sameWritten(mapped, given) ? {} : { mapped_from: given }) };
    }
    if (condition[KEYS.compare] === compareModes.value) {
      if (!statedIn(given, givenSaid)) notStated(conditionRef);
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
      if (!statedIn(given, givenSaid)) notStated(conditionRef);
      return { ...base, value: given };
    }
    if (typeof given === "string") {
      if (!statedIn(given, givenSaid)) notStated(conditionRef);
      return { ...base, value: given };
    }
    if (given === null || typeof given !== "object" || Array.isArray(given)) formInvalid(conditionRef, reasons.identity_forms);
    const named = new Set([...resource[KEYS.match_on], ...(resource[KEYS.select_by] ?? []).map((entry) => entry[KEYS.member])].map((member) => shortMember(resource[KEYS.records], member)));
    if (!Object.hasOwn(given, refs.element_forms.match) && !Object.keys(given).every((key) => named.has(key))) formInvalid(conditionRef, interleave(reasons.where_identity_forms, [formsFor(condition[KEYS.compare]).join(texts.list_separator), [...named].join(texts.list_separator)]));
    const nested: Answer = { from: provenances.person, said: givenSaid, ...(Object.hasOwn(given, refs.element_forms.match) ? { match: (given as JsonObject)[refs.element_forms.match] as Readonly<Record<string, JsonValue>> } : { match: given }) };
    const spec = this.selectSpec(conditionRef, nested, resource);
    this.conditionMatches.set(conditionRef, spec);
    this.deferred.push({ ref: conditionRef, consumer: beside.consumer ?? setRef, depth: depth + 1, kind: valueKinds.identity, source: resource, role: roles.condition });
    return { ...base, resource_step: spec.step, match: Object.fromEntries(Object.entries(spec.match ?? {}).map(([member, value]) => [shortMember(resource[KEYS.records], member), value])) };
  }

  private childList(child: ChildList): ListEntry | undefined {
    const entry = this.corpus.valueSource(child[KEYS.operation]);
    return isLoaded(entry) ? entry.document[KEYS.lists]?.find((list) => list[KEYS.records] === child[KEYS.records]) : undefined;
  }

  private async childCondition(setRef: string, conditionRef: string, base: SetCondition, child: ChildList, raw: JsonValue, said: string, depth: number): Promise<SetCondition> {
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
    const inner = parseChild(raw, conditionRef, base.compare, offered.map((condition) => conditionKey(list, condition)));
    const where = await this.conditions(conditionRef, offered, list, inner.where, said, depth + 1, true);
    this.deferred.push({ ref: conditionRef, consumer: setRef, depth: depth + 1, kind: valueKinds.identity, source: child, role: roles.child_list });
    return { ...base, child: { step: conditionRef, operation: child[KEYS.operation], records: child[KEYS.records], where, ...(inner.none ? { none: true as const } : {}) } };
  }

  private async supplier(task: Deferred): Promise<void> {
    if (this.steps.has(task.ref)) return;
    const found = await this.loaded(task.source[KEYS.operation]);
    if (typeof found === "string") {
      this.block(task.ref, task.kind, interleave(texts.blocked_source, [task.source[KEYS.operation], found]));
      return;
    }
    const list = found.loaded.document[KEYS.lists]?.find((entry) => entry[KEYS.records] === task.source[KEYS.records]);
    this.addStep({
      key: task.ref, operation: found.operation.id, name: found.operation.name, effect: found.operation.effect, role: task.role, serves: task.ref,
      ...(isChildList(task.source) ? {} : { source: task.source }), ...(list === undefined ? {} : { list }), after: new Set(),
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

  private async identityQuestion(context: StepContext, member: ValueMember, source: IdentitySource): Promise<Question> {
    const list = await this.listOf(source);
    const goal = context.goalIndex !== undefined;
    const named = (entry: { readonly member: string }) => list?.[KEYS.conditions].find((condition) => condition[KEYS.member] === entry[KEYS.member])?.[KEYS.meanings];
    const narrow = await Promise.all((source[KEYS.select_by] ?? []).map(async (entry) => ({ member: shortMember(source[KEYS.records], entry[KEYS.member]), values: [...await this.corpus.enumValues(entry[KEYS.enum_ref])], ...(named(entry) === undefined ? {} : { meanings: namesOf(named(entry)!) }) })));
    const listed = goal && list !== undefined ? await this.listConditions(source, list) : undefined;
    const candidates = this.sameAsCandidates(ref(context.key, member[KEYS.member]), source);
    const many = member[KEYS.many];
    const maxItems = many?.[KEYS.max_items];
    const rules = member[KEYS.records];
    return {
      ref: ref(context.key, member[KEYS.member]), kind: valueKinds.identity,
      ask: interleave(many !== undefined ? texts.identity_set_ask : texts.identity_ask, [listLabel(source), this.label(context, member[KEYS.member])]),
      why: this.why(context),
      answer_forms: {
        match: source[KEYS.match_on].map((entry) => shortMember(source[KEYS.records], entry)),
        ...(narrow.length ? { narrow_by: narrow } : {}),
        ...this.matchAs(source, list),
        id: shortMember(source[KEYS.records], source[KEYS.identity]),
        ...(goal ? { set: { ...(listed === undefined ? { conditions: [] } : { conditions_in: listed }), ...(many === undefined ? {} : { fills_list: true, ...(maxItems === undefined ? {} : { max_items_per_request: maxItems }) }) } } : {}),
        ...(many !== undefined ? { each: true } : {}),
        ...(candidates.length ? { same_as: candidates } : {}),
        ...(rules === undefined ? {} : { records_not_taken: this.recordRules(source, rules) }),
      },
    };
  }

  private matchAs(source: IdentitySource, list: ListEntry | undefined): JsonObject {
    const known = new Set([...source[KEYS.match_on], ...(source[KEYS.select_by] ?? []).map((entry) => entry[KEYS.member])]);
    const typed = typedMatch(list?.[KEYS.conditions] ?? [], source[KEYS.records]).filter((entry) => !known.has(entry.member));
    if (!typed.length) return {};
    const by: Record<string, string[]> = {};
    for (const entry of typed) (by[entry.compare] ??= []).push(shortMember(source[KEYS.records], entry.member));
    return { match_also: { ...by, says: texts.match_also_says } };
  }

  private async listConditions(source: IdentitySource, list: ListEntry): Promise<string> {
    const supplier = this.corpus.valueSource(source[KEYS.operation]);
    const key = isLoaded(supplier) && (supplier.document[KEYS.lists] ?? []).length > 1 ? ref(source[KEYS.operation], source[KEYS.records]) : source[KEYS.operation];
    if (this.lists.has(key)) return key;
    const conditions = await this.offeredConditions(list);
    const children = conditions.some((condition) => condition.compare === compareModes.child_list);
    const several = list[KEYS.conditions].some((condition) => !perRecord(condition) && valueOperatorsFor(condition[KEYS.compare], true).length > 0);
    const fragments = list[KEYS.conditions].some((condition) => fragmentOperators(condition).length > 0);
    const bounds = list[KEYS.conditions].some((condition) => takesOperators(condition[KEYS.compare]));
    const forms = [...(conditions.length ? [forms_.absent] : []), ...(several ? [forms_.several_values] : []), ...(fragments ? [forms_.fragment] : []), ...(bounds ? [forms_.bounds] : []), ...(children ? [forms_.child_list] : [])];
    this.lists.set(key, { list: listLabel(source), conditions: conditions as unknown as JsonValue, ...(forms.length ? { forms } : {}) });
    return key;
  }

  private referencedLists(): Record<string, JsonObject> {
    const used = new Set([...this.questions.map((question) => (question.answer_forms.set as JsonObject | undefined)?.conditions_in).filter((key): key is string => typeof key === "string"), ...this.readConditions.map((entry) => entry.conditions_in)]);
    return Object.fromEntries([...this.lists].filter(([key]) => used.has(key)));
  }

  private recordRules(source: IdentitySource, rules: RecordRules): JsonObject {
    const says = [
      ...(rules[KEYS.requires] ?? []).map((rule) => interleave(texts.records_required, [shortMember(source[KEYS.records], rule[KEYS.member]), JSON.stringify(rule[KEYS.values])])),
      ...(rules[KEYS.excludes] ?? []).map((rule) => interleave(texts.records_excluded, [shortMember(source[KEYS.records], rule[KEYS.member]), JSON.stringify(rule[KEYS.values])])),
    ];
    return { says, reason: rules[KEYS.reason], effect: texts.records_effect };
  }

  private async offeredCondition(list: ListEntry, condition: ListCondition, child: boolean): Promise<JsonObject> {
    const several = perRecord(condition) ? [] : [...valueOperatorsFor(condition[KEYS.compare], !child), ...fragmentOperators(condition)];
    const meanings = condition[KEYS.meanings];
    const resource = condition[KEYS.resource];
    return {
      member: conditionKey(list, condition), compare: condition[KEYS.compare],
      ...(takesOperators(condition[KEYS.compare]) ? { operators: [...operatorsFor(condition[KEYS.compare])], or_absent: true } : several.length ? { operators: [...several] } : {}),
      ...(condition[KEYS.compare] === compareModes.fixed_values ? { values: [...await this.allowedValues(condition)], ...(meanings === undefined ? {} : { meanings: namesOf(meanings) }) } : {}),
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
    for (const condition of list[KEYS.conditions]) {
      const child = condition[KEYS.child];
      if (child === undefined) { offered.push(await this.offeredCondition(list, condition, false)); continue; }
      const inner = this.childList(child);
      if (inner === undefined) continue;
      offered.push({
        member: conditionKey(list, condition), compare: condition[KEYS.compare], list: this.corpus.operation(child[KEYS.operation])?.name ?? child[KEYS.operation],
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
    const instruction = context.form.instruction?.(member[KEYS.member]);
    const question = (): Question => ({
      ref: key, kind: valueKinds.fixed_values, ask: interleave(texts.fixed_ask, [this.label(context, member[KEYS.member])]),
      why: this.why(context),
      answer_forms: { values: [...allowed], ...(meanings === undefined ? {} : { meanings: namesOf(meanings) }), ...(source[KEYS.applies_to] === undefined ? {} : { each_element: true }), ...(instruction === undefined ? {} : { instruction }) },
    });
    if (answer !== undefined) {
      const said = requireSaid(answer, key);
      if (answer.value === undefined) formInvalid(key, reasons.value_required);
      const given = answer.value;
      const listed = (source[KEYS.applies_to] !== undefined || answer.per_element === true) && Array.isArray(given);
      if (!listed && (Array.isArray(given) || isObject(given))) formInvalid(key, reasons.one_value);
      const items = listed ? given : [given];
      const mapped = items.map((item) => mapAllowedValue(item, allowed, meanings));
      const unstated = items.filter((item, index) => !statedAs(item, said, mapped[index], meanings));
      const unmapped = items.filter((_, index) => mapped[index] === undefined);
      if (unstated.length > 0 || unmapped.length > 0) {
        const open = unstated.length > 0 ? unstated : unmapped;
        const reason = unstated.length > 0 ? "not_stated" : open.some((item) => fittingValues(item, allowed, meanings).length > 1) ? "fits_several" : "fits_none";
        this.record(this.base(context, member, required, states.unresolved, this.provenance(answer)));
        this.questions.push({ ...question(), why: this.why(context), answer_forms: { ...this.clarify(this.label(context, member[KEYS.member]), open, said, allowed, meanings, reason), ...(source[KEYS.applies_to] === undefined ? {} : { each_element: true }), ...(instruction === undefined ? {} : { instruction }) } });
        return;
      }
      const value = listed ? mapped as JsonValue[] : mapped[0]!;
      const changed = items.some((item, index) => !sameWritten(mapped[index]!, item));
      this.record(this.base(context, member, required, states.stated, { binding: { kind: bindings.value, value }, ...this.provenance(answer), ...(changed ? { mapped_from: given } : {}) }));
      return;
    }
    if (required && allowed.length === 1 && source[KEYS.applies_to] === undefined) {
      this.record(this.base(context, member, required, states.fixed, { binding: { kind: bindings.value, value: allowed[0]! } }));
      return;
    }
    if (!required) {
      this.fixedOptions.set(key, { values: allowed, ...(meanings === undefined ? {} : { meanings }), ...(instruction === undefined ? {} : { instruction }) });
      this.record(this.base(context, member, required, states.left_out));
      return;
    }
    this.record(this.base(context, member, required, states.unresolved));
    this.questions.push(question());
  }

  private personQuestion(context: StepContext, member: ValueMember, why?: string): Question {
    const credential = context.form.credential?.(member[KEYS.member]);
    const instruction = credential === undefined ? undefined : context.form.credentialInstruction?.(member[KEYS.member]);
    const personForm = member[KEYS.form];
    const accepts = member[KEYS.accepts];
    return {
      ref: ref(context.key, member[KEYS.member]), kind: member[KEYS.kind],
      ask: credential !== undefined ? interleave(texts.credential_ask, [this.label(context, member[KEYS.member])]) : interleave(texts.person_ask, [this.label(context, member[KEYS.member])]) + (personForm === undefined ? "" : interleave(texts.person_ask_form, [personForm[KEYS.evidence]])), why: why ?? this.why(context),
      answer_forms: {
        value: true,
        ...(credential === undefined ? {} : { credential }),
        ...(instruction === undefined ? {} : { credential_instruction: instruction }),
        ...(context.form.sqlToken?.(member[KEYS.member]) === undefined ? {} : { sql_token: { marker: context.form.sqlToken(member[KEYS.member])!.marker, says: context.form.sqlToken(member[KEYS.member])!.says } }),
        ...(this.takesFile(context, member) ? { file: texts.file_says } : {}),
        ...(this.takesFileSet(context, member) ? { set_of_files: texts.file_set_says } : {}),
        ...(personForm === undefined ? {} : { form: { ...personForm } }),
        ...(member[KEYS.existing] === undefined ? {} : { existing: member[KEYS.existing] }),
        ...(accepts === undefined ? {} : { accepts: accepts.map((entry) => ({ ...entry })) }),
        ...(member[KEYS.kind] === valueKinds.gap && member[KEYS.gap] !== undefined ? { gap: member[KEYS.gap] } : {}),
      },
    };
  }

  private takesFile(context: StepContext, member: ValueMember): boolean {
    const content = (context.loaded.document[KEYS.content] ?? []).some((entry) => isUnder(member[KEYS.member], entry[KEYS.input]) && !context.loaded.document[KEYS.members].some((other) => other[KEYS.encoded] !== undefined && isUnder(other[KEYS.member], entry[KEYS.input])));
    return member[KEYS.kind] === valueKinds.person && member[KEYS.existing] === undefined && member[KEYS.accepts] === undefined && requestAddress(member[KEYS.member])?.section === refs.body_section && (context.form.fileBytes?.(member[KEYS.member]) === true || context.form.longText?.(member[KEYS.member]) === true && (member[KEYS.encoded] !== undefined || content));
  }

  private takesFileSet(context: StepContext, member: ValueMember): boolean {
    return context.goalIndex !== undefined && !member[KEYS.member].includes(sourcesConfig.addresses.array_marker) && this.takesFile(context, member);
  }

  private secretAnswer(form: PlanningForm, member: string, key: string, answer: Answer): void {
    if (form.secret?.(member, answer.value ?? null) !== true) return;
    formInvalid(key, requestsConfig.secrets.refused, { violations: [{ ref: key, code: requestsConfig.violations.codes.secret_refused }], ...secretGuidance() });
  }

  private checkValue(context: StepContext, member: ValueMember, key: string, value: JsonValue, remedy = ""): void {
    const violations = context.form.violations?.(member[KEYS.member], value) ?? [];
    if (!violations.length) return;
    const says: Readonly<Record<string, readonly string[]>> = reasons.value_violations;
    const sentences = violations.map((violation) => interleave(says[violation.bound ?? violation.code] ?? says.other!, [violation.expected ?? violation.bound ?? violation.code]));
    const stated = sentences.join(texts.list_separator);
    const credential = context.form.credential?.(member[KEYS.member]) !== undefined;
    if (!credential && !violations.some((violation) => violation.withheld === true)) formInvalid(key, interleave(reasons.value_contract, [JSON.stringify(value), stated]) + remedy);
    formInvalid(key, interleave(credential ? reasons.credential_contract : reasons.value_withheld, [stated]) + remedy, { violations: violations.map((violation) => ({ ref: key, code: violation.code })) });
  }

  private checkAccepted(member: ValueMember, key: string, stated: readonly JsonValue[]): void {
    const known: Readonly<Record<string, { readonly source: string; readonly flags: string }>> = planningConfig.formats.accepted_forms;
    const forms = member[KEYS.accepts] ?? [];
    if (forms.length === 0 || forms.some((entry) => !Object.hasOwn(known, entry[KEYS.form]))) return;
    const unfit = stated.find((value) => typeof value !== "string" || !forms.some((entry) => pattern(known[entry[KEYS.form]]!).test(value)));
    if (unfit === undefined) return;
    const listed = forms.map((entry) => {
      const when = entry[KEYS.when];
      return entry[KEYS.form] + (when === undefined ? "" : interleave(reasons.form_when, [when]));
    }).join(texts.list_separator);
    formInvalid(key, interleave(reasons.form_not_accepted, [JSON.stringify(unfit), listed]));
  }

  private person(context: StepContext, member: ValueMember, required: boolean, exact: boolean, ask?: string, remedy?: string): void {
    const key = ref(context.key, member[KEYS.member]);
    const answer = this.answer(key);
    if (answer !== undefined) {
      const said = requireSaid(answer, key);
      if (answer.from_record !== undefined) {
        this.fromRecord.push({ ref: key, step: context.key, set: answer.from_record.set, member: answer.from_record.member });
        this.record(this.base(context, member, required, states.from_record, { binding: { kind: bindings.from_record, set: answer.from_record.set, member: answer.from_record.member }, ...this.provenance(answer) }));
        return;
      }
      if (answer.set !== undefined) {
        const named = answer.set;
        if (named === wholeSet || "where" in named || exact || !this.takesFileSet(context, member)) formInvalid(key, reasons.file_set_not_allowed);
        if (this.set !== undefined) refuse(errors.second_set, [key]);
        if (("folder" in named ? [named.folder] : named.files).some((path) => !statedIn(path, said))) notStated(key);
        this.set = { ref: key, step: context.key, fills: false };
        this.record(this.base(context, member, required, states.set, { binding: { kind: bindings.set, step: key, where: [], files: named }, ...this.provenance(answer) }));
        return;
      }
      if (answer.files !== undefined) {
        if (exact || !this.takesFile(context, member)) formInvalid(key, reasons.file_not_allowed);
        if (answer.files.some((path) => !statedIn(path, said))) notStated(key);
        this.record(this.base(context, member, required, states.stated, { binding: { kind: bindings.files, paths: [...answer.files] }, ...this.provenance(answer) }));
        return;
      }
      if (answer.file !== undefined) {
        if (exact || !this.takesFile(context, member)) formInvalid(key, reasons.file_not_allowed);
        if (!statedIn(answer.file, said)) notStated(key);
        this.record(this.base(context, member, required, states.stated, { binding: { kind: bindings.file, path: answer.file }, ...this.provenance(answer) }));
        return;
      }
      if (answer.value === undefined) formInvalid(key, reasons.value_required);
      if (answer.per_element !== true && (Array.isArray(answer.value) || isObject(answer.value))) this.checkValue(context, member, key, answer.value, remedy);
      const stated = answer.per_element === true && Array.isArray(answer.value) ? answer.value.filter((value) => value !== null) : [answer.value];
      if ((exact || member[KEYS.existing] !== undefined || member[KEYS.accepts] !== undefined) && stated.some((value) => !statedIn(value, said))) notStated(key);
      this.checkValue(context, member, key, answer.value, remedy);
      this.checkAccepted(member, key, stated);
      this.record(this.base(context, member, required, states.stated, { binding: { kind: bindings.value, value: answer.value }, ...this.provenance(answer) }));
      return;
    }
    if (member[KEYS.qualifies] !== undefined) this.qualifiers.push({ ref: key, context, member });
    if (!required) { this.record(this.base(context, member, required, states.left_out)); return; }
    this.record(this.base(context, member, required, states.unresolved));
    const question = member[KEYS.kind] === valueKinds.gap
      ? { ...this.personQuestion(context, member), ask: ask ?? interleave(texts.gap_external_ask, [this.label(context, member[KEYS.member]), member[KEYS.gap] ?? ""]) }
      : this.personQuestion(context, member);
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
    if (context.consumer !== undefined) requireSaid(answer, key);
    if (answer.value === undefined) formInvalid(key, reasons.value_required);
    this.checkValue(context, member, key, answer.value);
    this.record(this.base(context, member, required, states.stated, { binding: { kind: bindings.value, value: answer.value }, ...this.provenance(answer) }));
  }

  private runtimeValue(context: StepContext, member: ValueMember, required: boolean): void {
    const source = member[KEYS.source] as RuntimeSource;
    const key = ref(context.key, member[KEYS.member]);
    const answer = this.answer(key);
    if (answer !== undefined) {
      if (answer.token === undefined || answer.from === provenances.client) formInvalid(key, reasons.token_form);
      this.record(this.base(context, member, required, states.stated, { binding: { kind: bindings.token, token: answer.token }, ...this.provenance(answer) }));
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
    const by = this.label(context, lookup[KEYS.by]);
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
      this.questions.push({
        ref: key, kind: member[KEYS.kind], ask: interleave(texts.lookup_ask, [String(kind), this.label(context, member[KEYS.member]), listLabel(source)]), why: this.why(context),
        answer_forms: { match: matchNames(source), value: true, ...(member[KEYS.gap] === undefined ? {} : { gap: member[KEYS.gap] }) },
      });
      return;
    }
    this.used.add(key);
    const spec = this.selectSpec(key, given, source);
    this.record(this.base(context, member, required, states.stated, { binding: { kind: bindings.select, ...spec }, ...this.provenance(given) }));
    this.deferred.push({ ref: key, consumer: context.key, depth: context.depth, kind: member[KEYS.kind], source, role: roles.lookup });
  }

  private lookupOff(context: StepContext, member: ValueMember, kind: string): string {
    const signInName = member[KEYS.sign_in_name];
    const taking = signInName?.[KEYS.for] === kind ? signInName[KEYS.operations] : [];
    const named = taking.map((id) => interleave(texts.operation_named, [id, this.corpus.operation(id)?.name ?? ""])).join(texts.list_separator);
    return taking.length ? interleave(texts.gap_lookup_off_by_name, [this.label(context, member[KEYS.member]), kind, named]) : interleave(texts.gap_lookup_off, [this.label(context, member[KEYS.member]), kind]);
  }

  private async gap(context: StepContext, member: ValueMember, required: boolean, known: Known): Promise<void> {
    const key = ref(context.key, member[KEYS.member]);
    if ((member[KEYS.gap] ?? "").startsWith(words.external_gap_prefix)) {
      const lookup = member[KEYS.lookup];
      if (lookup !== undefined && !member[KEYS.member].includes(sourcesConfig.addresses.array_marker)) return this.lookup(context, member, required, lookup, known);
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
      const valid = target !== undefined && target.kind === valueKinds.identity && target.ref !== entry.ref && ([states.stated, states.set, states.each, states.same_as, states.supplied_by_step] as readonly InputState[]).includes(target.state)
        && this.compatible(this.identitySources.get(entry.ref), this.identitySources.get(entry.target));
      if (!valid) formInvalid(entry.ref, reasons.same_as_target + this.sameAsCandidates(entry.ref, this.identitySources.get(entry.ref)!).join(texts.list_separator));
    }
  }

  private resolveSameAs(key: string, seen = new Set<string>()): string {
    const input = this.byRef.get(key);
    if (input?.binding?.kind !== bindings.same_as || seen.has(key)) return key;
    seen.add(key);
    return this.resolveSameAs(input.binding.ref, seen);
  }

  private readBy(inner: PlannedSet, outer: PlannedSet): boolean {
    return inner.step === outer.step && (inner.source?.[KEYS.context] ?? []).some((entry) => {
      const bound = this.byRef.get(ref(inner.ref, entry[KEYS.input]))?.binding;
      return bound?.kind === bindings.context && bound.ref === outer.ref;
    });
  }

  private nestSets(): void {
    const first = this.set;
    const second = this.outer;
    if (first === undefined || second === undefined) return;
    const inner = this.readBy(first, second) ? first : this.readBy(second, first) ? second : undefined;
    if (inner === undefined) refuse(errors.second_set, [second.ref]);
    const outer = inner === first ? second : first;
    if (inner.fills || outer.fills) throw new PlanRefusal(errors.nested_fill.code, errors.nested_fill.message);
    const binding = this.byRef.get(inner.ref)?.binding;
    if (inner.source === undefined || outer.source === undefined) refuse(errors.second_set, [second.ref]);
    const perRecord = binding?.kind === bindings.set ? binding.where.find((condition) => resourceSteps(condition).length > 0 || condition.child !== undefined) : undefined;
    if (perRecord !== undefined) refuse(errors.nested_condition, [perRecord.ref]);
    this.set = inner;
    this.outer = outer;
  }

  private recordMembers(set: PlannedSet): string[] {
    if (set.source === undefined) return [...planningConfig.content.file_set.members];
    const name = set.source[KEYS.name];
    return [...new Set([...set.source[KEYS.match_on], ...(name === null ? [] : [name]), ...(set.list?.[KEYS.show] ?? [])])];
  }

  private shortOf(set: PlannedSet, member: string): string {
    return set.source === undefined ? member : shortMember(set.source[KEYS.records], member);
  }

  private finishSet(): void {
    this.nestSets();
    const set = this.set;
    if (set === undefined) return;
    const once: string[] = [];
    for (const key of this.goalSteps) {
      if (key === set.step || this.tiedToSet(key, set) || !this.handsOn(key)) break;
      once.push(key);
    }
    this.once = once;
    if (set.fills) {
      if (this.goalSteps.some((key) => key !== set.step && !once.includes(key))) throw new PlanRefusal(errors.set_with_many_goals.code, errors.set_with_many_goals.message);
      return;
    }
    const repeating = new Set<string>([set.step]);
    for (const key of this.goalSteps) {
      if (key === set.step || once.includes(key)) continue;
      const tied = this.tiedToSet(key, set) || this.inputs.some((input) => input.step === key && input.binding?.kind === bindings.hand_over && repeating.has(input.binding.step));
      const open = this.inputs.filter((input) => input.step === key && input.kind === valueKinds.identity && input.state === states.unresolved);
      if (!tied && open.length === 0) throw new PlanRefusal(errors.goal_not_tied.code, interleave(errors.goal_not_tied.parts, [key]) + this.contentReads(key));
      if (!tied) {
        for (const input of open) {
          const index = this.questions.findIndex((question) => question.ref === input.ref);
          const question = this.questions[index];
          if (question === undefined) continue;
          const candidates = Array.isArray(question.answer_forms.same_as) ? question.answer_forms.same_as : [];
          const offered = set.source !== undefined && this.compatible(this.identitySources.get(input.ref), set.source) ? [set.ref, ...candidates.filter((candidate) => candidate !== set.ref)] : candidates;
          this.questions[index] = { ...question, why: question.why + texts.sentence_separator + interleave(errors.goal_not_tied.parts, [key]) + this.contentReads(key), answer_forms: { ...question.answer_forms, ...(offered.length ? { same_as: offered } : {}) } };
        }
      }
      repeating.add(key);
    }
    for (const key of this.goalSteps) if (!once.includes(key)) this.steps.get(key)!.repeat = set.ref;
  }

  private tiedToSet(key: string, set: PlannedSet): boolean {
    return this.inputs.some((input) => input.step === key && input.binding?.kind === bindings.same_as && this.resolveSameAs(input.ref) === set.ref);
  }

  private handsOn(key: string): boolean {
    return this.inputs.some((input) => input.binding?.kind === bindings.hand_over && input.binding.step === key);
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
    const served = step.serves === undefined ? undefined : this.byRef.get(step.serves);
    return step.role === roles.lookup && served !== undefined && goals.has(served.step)
      && waited.every((key) => this.set === undefined || this.once.includes(key))
      && !this.inputs.some((input) => input.step === step.key && this.throughSet(input));
  }

  private finishFromRecord(): void {
    for (const entry of this.fromRecord) {
      const set = this.outer?.ref === entry.set ? this.outer : this.set;
      const step = this.steps.get(entry.step);
      const members = set === undefined ? [] : this.recordMembers(set);
      const full = set === undefined ? undefined : members.find((candidate) => this.shortOf(set, candidate) === entry.member);
      if (set === undefined || entry.set !== set.ref || step?.repeat !== this.set?.ref || full === undefined) {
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
      this.personQuestions.push({ ref: entry.ref, step: entry.context.key, question: this.personQuestion(entry.context, entry.member, interleave(texts.why_qualifies, [supplied.map(memberName).join(texts.list_separator)])) });
    }
  }

  private withRecordForm(stepKey: string, question: Question): Question {
    const set = this.set;
    if (set === undefined || this.steps.get(stepKey)?.repeat !== set.ref) return question;
    const form = (target: PlannedSet): JsonObject => ({ set: target.ref, members: [...new Set(this.recordMembers(target).map((entry) => this.shortOf(target, entry)))] });
    return { ...question, ask: interleave(texts.person_per_record_ask, [question.ref]), answer_forms: { ...question.answer_forms, from_record: { ...form(set), ...(this.outer === undefined ? {} : { outer: form(this.outer) }) } } };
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
      for (const condition of input.binding.where) {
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

  private elements(input: PlanInput, seen = new Set<string>()): boolean {
    const binding = input.binding;
    if (binding === undefined || seen.has(input.ref)) return false;
    seen.add(input.ref);
    switch (binding.kind) {
      case bindings.each: return true;
      case bindings.set: return this.set?.ref === input.ref && this.set.fills;
      case bindings.value: return Array.isArray(binding.value);
      case bindings.same_record: case bindings.same_as: {
        const anchor = this.byRef.get(binding.kind === bindings.same_record ? binding.anchor : binding.ref);
        return anchor !== undefined && this.elements(anchor, seen);
      }
      default: return false;
    }
  }

  private levelsOf(member: string, marker: string): number {
    return member.split(marker).length - 1;
  }

  private arrayDepth(input: PlanInput, seen = new Set<string>()): number {
    const binding = input.binding;
    if (binding === undefined || seen.has(input.ref)) return 0;
    seen.add(input.ref);
    switch (binding.kind) {
      case bindings.each: return 1;
      case bindings.set: return this.set?.ref === input.ref && this.set.fills ? 1 : 0;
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
    for (const step of steps) {
      if (goals.has(step.key)) continue;
      const waited = goalsBefore(steps, step.key);
      if (waited.length && !this.duringRun(step, waited, goals)) this.block(step.key, step.role, interleave(texts.blocked_lookup_after_write, [step.serves ?? step.key]));
      else if (step.role === roles.lookup && this.inputs.some((input) => input.step === step.key && this.throughSet(input))) this.block(step.key, step.role, interleave(texts.blocked_lookup_under_set, [step.serves ?? step.key, this.set?.ref ?? ""]));
    }
    this.unplaceable(goals);
    const operations = [...this.operations.values()].sort((left, right) => left.id.localeCompare(right.id));
    const rules = this.corpus.layer.rules_sha256 ?? "";
    const plan_sha256 = digestHex(JSON.stringify(canonical({ goal: this.request.goal, answers: this.request.answers, operations, rules, ...(this.kinUsed ? { in_kind: this.corpus.kin.sha256 ?? "" } : {}) })));
    const optional = this.inputs.filter((input) => input.state === states.left_out && goals.has(input.step) && !this.unanswerable.has(input.ref)).map((input) => {
      const source = this.identitySources.get(input.ref);
      const fixed = this.fixedOptions.get(input.ref);
      return this.withSecretNotice({ ref: input.ref, kind: input.kind, ...(source === undefined ? {} : { match: source[KEYS.match_on].map((entry) => shortMember(source[KEYS.records], entry)) }), ...(fixed === undefined ? {} : { values: [...fixed.values], ...(fixed.meanings === undefined ? {} : { meanings: namesOf(fixed.meanings) }), ...(fixed.instruction === undefined ? {} : { instruction: fixed.instruction }) }) });
    });
    const proposed = this.proposals.filter((entry) => this.byRef.get(entry.ref)?.binding?.kind === bindings.hand_over);
    return Object.freeze({
      proposed: Object.freeze(proposed), optional: Object.freeze(optional), lists: Object.freeze(this.referencedLists()), read_conditions: Object.freeze([...this.readConditions]), written_lists: Object.freeze(this.writtenLists.map((entry) => this.withSecretNotice(entry))), without_content: Object.freeze(this.withoutContent()),
      goal: this.request.goal, answers: this.request.answers, steps, inputs: Object.freeze([...this.inputs]), questions: Object.freeze(this.questions.map((question) => this.questionWithSecretNotice(question))), blocked: Object.freeze(this.blocked.map((entry) => this.withSecretNotice(entry))),
      secret_inputs: Object.freeze([...this.secrets].map(([key, when]) => ({ key, when }))),
      ...(this.set === undefined ? {} : { set: { ref: this.set.ref, step: this.set.step, fills: this.set.fills, ...(this.outer === undefined ? {} : { outer: this.outer.ref }), ...(this.once.length ? { once: this.once } : {}) } }),
      follow_ups: this.followUps(),
      operations, rules_sha256: rules, runnable: this.questions.length === 0 && this.blocked.length === 0, plan_sha256,
    });
  }
}

function name(condition: ListCondition): string {
  return memberName(condition[KEYS.member]);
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
