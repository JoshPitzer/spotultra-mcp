import { KEYS, compareModes, enumChoicesView, fieldTree, interleave, isArrayMember, isGapResource, isObject, sameNameKey, shortMember, shared, type EnumChoices, type IdentitySource, type JsonObject, type JsonValue, type ListCondition, type ListEntry, type RecordRequirement, type RecordRules, type ValueMember } from "@spotultra/server-core";
import { bindings, manyFills, states, valueKinds, wholeSet } from "./codes.js";
import { planningConfig } from "./config.js";
import { inputLabel, inputReason } from "./input-forms.js";
import { formInvalid, offeredMembers, selectedSet } from "./request.js";
import { ref, type StepContext } from "./step-context.js";
import type { Answer, InputState, OwnSource, PlanInput, Question, SelectSpec } from "./types.js";
import { formsFor, typedMatch } from "./where.js";
import { matchOf, soleForm } from "./element-answers.js";
import { blank, namesOf } from "./words.js";

const { errors, refs, texts } = planningConfig;
const reasons = errors.reasons;
type ListForIdentity = (source: IdentitySource) => ListEntry | undefined;

interface QuestionFacts {
  readonly list: ListEntry | undefined;
  readonly candidates: string[];
  readonly listed: JsonObject | undefined;
  readonly enumChoices: readonly EnumChoices[];
}

export function ownSource(operation: string, collection: string, list: ListEntry): OwnSource {
  const shown = list[KEYS.show][0] ?? null;
  const statedKey = list[KEYS.key];
  const statedName = list[KEYS.name];
  const recordKey = statedKey === undefined ? [list[KEYS.records] + shared.addresses.member_separator + refs.own_identity] : statedKey;
  const name = statedName === undefined ? shown : statedName;
  const identity = recordKey?.[0] ?? list[KEYS.records];
  const label = recordKey === null ? name ?? shown : null;
  return { [KEYS.operation]: operation, [KEYS.collection]: collection, [KEYS.scope]: list[KEYS.scope], [KEYS.records]: list[KEYS.records], [KEYS.identity]: identity, [KEYS.name]: name, [KEYS.match_on]: list[KEYS.match_on] ?? [], [KEYS.paging]: list[KEYS.paging], [KEYS.key]: recordKey, label };
}

export function listLabel(source: { readonly collection: string; readonly operation: string }): string {
  return interleave(texts.list_label, [source[KEYS.collection], source[KEYS.operation]]);
}

export function matchNames(source: IdentitySource): string[] {
  return source[KEYS.match_on].map((entry) => shortMember(source[KEYS.records], entry));
}

export function noListFits(key: string, sources: readonly IdentitySource[]): never {
  return formInvalid(key, reasons.lookup_any_of_none, { [refs.replies.members]: Object.fromEntries(sources.map((source) => [listLabel(source), fieldTree(matchNames(source))])) });
}

function elementAnswer(key: string, element: Readonly<Record<string, JsonValue>>): Answer {
  const match = matchOf(element);
  if (match !== undefined) return { match };
  const sole = soleForm(element);
  if ((sole?.form === refs.element_forms.id || sole?.form === refs.element_forms.token) && typeof sole.raw === "string" && sole.raw.length > 0) return { [sole.form]: sole.raw };
  return formInvalid(key, reasons.record_forms);
}

export function namesRecord(answer: Answer): boolean {
  return answer.match !== undefined || answer.id !== undefined || answer.token !== undefined;
}

export function answerToken(key: string, answer: Answer): string {
  if (answer.token === undefined) formInvalid(key, reasons.token_form);
  return answer.token;
}

export function conditionToken(key: string, answer: Answer, condition: ListCondition, perRecord: boolean) {
  const token = answerToken(key, answer);
  const resource = condition[KEYS.compare] === compareModes.identity ? condition[KEYS.resource] : condition[KEYS.compare] === compareModes.value ? condition[KEYS.lookup]?.[KEYS.source] : undefined;
  if (resource === undefined || isGapResource(resource)) formInvalid(key, reasons.token_no_list);
  if (perRecord) formInvalid(key, reasons.token_per_record);
  return { token, resource_step: key, resource_operation: resource[KEYS.operation] };
}

const reusableStates: readonly InputState[] = [states.stated, states.set, states.each, states.same_as, states.supplied_by_step];

export function checkSameAsTarget(key: string, stated: string, target: PlanInput | undefined, compatible: boolean, candidates: () => readonly string[]): void {
  if (compatible && target !== undefined && target.ref !== key && reusableStates.includes(target.state)) return;
  formInvalid(key, reasons.same_as_target + candidates().join(texts.list_separator), {}, stated);
}

function matchMembers(source: IdentitySource, listFor: ListForIdentity): ReadonlyMap<string, string> {
  const allowed = new Map<string, string>();
  for (const entry of source[KEYS.match_on]) allowed.set(shortMember(source[KEYS.records], entry), entry);
  for (const entry of source[KEYS.select_by] ?? []) allowed.set(shortMember(source[KEYS.records], entry[KEYS.member]), entry[KEYS.member]);
  const typed = typedMatch(listFor(source)?.[KEYS.conditions] ?? [], source[KEYS.records]);
  for (const entry of typed) if (!allowed.has(shortMember(source[KEYS.records], entry.member))) allowed.set(shortMember(source[KEYS.records], entry.member), entry.member);
  return allowed;
}

export function selectSpec(key: string, answer: Answer, source: IdentitySource, listFor: ListForIdentity): SelectSpec {
  if (answer.token !== undefined) {
    return { step: key, token: answerToken(key, answer) };
  }
  if (answer.id !== undefined) {
    return { step: key, id: answer.id };
  }
  const allowed = matchMembers(source, listFor);
  const match: Record<string, JsonValue> = {};
  const named = new Map([...allowed].map(([name, full]) => [sameNameKey(name), full]));
  for (const [name, value] of Object.entries(answer.match ?? {})) {
    const full = named.get(sameNameKey(name));
    if (full === undefined) formInvalid(key, reasons.match_members, offeredMembers([...allowed.keys()]));
    if (isObject(value) || Array.isArray(value) || blank(value)) formInvalid(key, reasons.match_value);
    match[full] = value;
  }
  return { step: key, match };
}

export function identityAnswer(context: StepContext, member: ValueMember, source: IdentitySource, answer: Answer, listFor: ListForIdentity) {
  const key = ref(context.key, member[KEYS.member]);
  if (answer.same_as !== undefined) {
    return { kind: bindings.same_as, ref: answer.same_as };
  }
  if (answer.set !== undefined) {
    if (!selectedSet(answer.set)) formInvalid(key, reasons.set_not_allowed);
    if (member[KEYS.many]?.[KEYS.fill] === manyFills.named) formInvalid(key, reasons.named_only);
    return { kind: bindings.set, where: answer.set === wholeSet ? undefined : answer.set.where };
  }
  const single = namesRecord(answer);
  const each = answer.elements !== undefined ? answer.elements.map((element) => elementAnswer(key, element)) : member[KEYS.many] !== undefined && single && !isArrayMember(member[KEYS.member]) ? [answer] : undefined;
  if (each !== undefined) {
    if (member[KEYS.many] === undefined) formInvalid(key, reasons.each_not_allowed);
    const elements = each.map((element) => selectSpec(key, element, source, listFor));
    return { kind: bindings.each, elements };
  }
  if (!single) formInvalid(key, reasons.record_forms, offeredMembers(matchNames(source)));
  return { kind: bindings.select, ...selectSpec(key, answer, source, listFor) };
}

export function recordMembersFor(anchor: IdentitySource, list: ListEntry | undefined, source: IdentitySource): string[] {
  return (list?.[KEYS.conditions] ?? []).filter((condition) => {
    const resource = condition[KEYS.resource];
    return condition[KEYS.compare] === compareModes.identity && resource !== undefined && !isGapResource(resource) && resource[KEYS.operation] === source[KEYS.operation] && resource[KEYS.records] === source[KEYS.records]
      && !(resource[KEYS.operation] === anchor[KEYS.operation] && resource[KEYS.records] === anchor[KEYS.records] && resource[KEYS.identity] === condition[KEYS.member])
      && !isArrayMember(shortMember(anchor[KEYS.records], condition[KEYS.member]));
  }).map((condition) => condition[KEYS.member]);
}

function matchNamed(source: IdentitySource): readonly string[] {
  return [...new Set([...source[KEYS.match_on], ...(source[KEYS.select_by] ?? []).map((entry) => entry[KEYS.member])].map((member) => shortMember(source[KEYS.records], member)))];
}

export function matchesByName(source: IdentitySource, stated: readonly string[]): boolean {
  const named = new Set(matchNamed(source).map(sameNameKey));
  return stated.every((name) => named.has(sameNameKey(name)));
}

export function conditionSelection(conditionRef: string, given: JsonValue, resource: IdentitySource, condition: ListCondition, listFor: ListForIdentity): SelectSpec {
  if (given === null || typeof given !== "object" || Array.isArray(given)) formInvalid(conditionRef, reasons.record_forms);
  if (!Object.hasOwn(given, refs.element_forms.match) && !matchesByName(resource, Object.keys(given))) formInvalid(conditionRef, interleave(reasons.where_identity_forms, [formsFor(condition[KEYS.compare]).join(texts.list_separator)]), offeredMembers(matchNamed(resource)));
  const nested: Answer = { ...(Object.hasOwn(given, refs.element_forms.match) ? { match: (given as JsonObject)[refs.element_forms.match] as Readonly<Record<string, JsonValue>> } : { match: given }) };
  return selectSpec(conditionRef, nested, resource, listFor);
}

function matchAs(source: IdentitySource, list: ListEntry | undefined): JsonObject {
  const known = new Set([...source[KEYS.match_on], ...(source[KEYS.select_by] ?? []).map((entry) => entry[KEYS.member])]);
  const typed = typedMatch(list?.[KEYS.conditions] ?? [], source[KEYS.records]).filter((entry) => !known.has(entry.member));
  if (!typed.length) return {};
  const by: Record<string, string[]> = {};
  for (const entry of typed) (by[entry.compare] ??= []).push(shortMember(source[KEYS.records], entry.member));
  return { [refs.replies.match_also]: by };
}

export function ruleAllows(member: string, rules: RecordRules | undefined): (value: JsonValue) => boolean {
  const ruled = (list: readonly RecordRequirement[] | undefined) => (list ?? []).filter((rule) => rule[KEYS.member] === member).map((rule) => rule[KEYS.values].map(String));
  const requires = ruled(rules?.[KEYS.requires]);
  const excludes = ruled(rules?.[KEYS.excludes]);
  return (value) => requires.every((values) => values.includes(String(value))) && !excludes.some((values) => values.includes(String(value)));
}

function allowedChoices(choices: EnumChoices, allows: (value: JsonValue) => boolean): EnumChoices {
  const deprecated = choices.deprecated_values?.filter((entry) => allows(entry.value));
  return { values: choices.values.filter(allows), ...(deprecated?.length ? { deprecated_values: deprecated } : {}) };
}

export function identityQuestion(context: StepContext, member: ValueMember, source: IdentitySource, facts: QuestionFacts): Question {
  const { list, candidates, listed } = facts;
  const narrow = (source[KEYS.select_by] ?? []).map((entry, index) => {
    const meanings = list?.[KEYS.conditions].find((condition) => condition[KEYS.member] === entry[KEYS.member])?.[KEYS.meanings];
    const allows = ruleAllows(entry[KEYS.member], member[KEYS.records]);
    return { member: shortMember(source[KEYS.records], entry[KEYS.member]), ...enumChoicesView(allowedChoices(facts.enumChoices[index]!, allows)), ...(meanings === undefined ? {} : { meanings: namesOf(Object.fromEntries(Object.entries(meanings).filter(([value]) => allows(value)))) }) };
  });
  const many = member[KEYS.many];
  const maxItems = many?.[KEYS.max_items];
  return {
    ref: ref(context.key, member[KEYS.member]), kind: valueKinds.identity,
    ask: interleave(many !== undefined ? texts.identity_set_ask : texts.identity_ask, [listLabel(source), inputLabel(context, member[KEYS.member])]),
    why: inputReason(context),
    answer_forms: {
      match: matchNames(source),
      ...(narrow.length ? { [refs.replies.narrow_by]: narrow } : {}),
      ...matchAs(source, list),
      id: shortMember(source[KEYS.records], source[KEYS.identity]),
      set: { ...(listed === undefined ? { conditions: [] } : listed), ...(many === undefined ? {} : { fills_list: true, ...(maxItems === undefined ? {} : { max_items_per_request: maxItems }) }) },
      ...(many !== undefined ? { each: true } : {}),
      ...(candidates.length ? { same_as: candidates } : {}),
    },
  };
}
