import { KEYS, compareModes, enumChoicesView, interleave, isGapResource, isObject, shortMember, sourcesConfig, type EnumChoices, type IdentitySource, type JsonObject, type JsonValue, type ListCondition, type ListEntry, type RecordRules, type ValueMember } from "@spotultra/server-core";
import { bindings, manyFills, states, valueKinds, wholeSet } from "./codes.js";
import { planningConfig } from "./config.js";
import { inputLabel, inputReason } from "./input-forms.js";
import { formInvalid } from "./request.js";
import { ref, type StepContext } from "./step-context.js";
import type { Answer, InputState, OwnSource, PlanInput, Question, SelectSpec } from "./types.js";
import { formsFor, typedMatch } from "./where.js";
import { blank, namesOf } from "./words.js";

const { errors, refs, texts } = planningConfig;
const reasons = errors.reasons;
type ListForIdentity = (source: IdentitySource) => ListEntry | undefined;

interface QuestionFacts {
  readonly list: ListEntry | undefined;
  readonly candidates: string[];
  readonly listed: string | undefined;
  readonly enumChoices: readonly EnumChoices[];
}

export function ownSource(operation: string, collection: string, list: ListEntry): OwnSource {
  const shown = list[KEYS.show][0] ?? null;
  const statedKey = list[KEYS.key];
  const statedName = list[KEYS.name];
  const recordKey = statedKey === undefined ? [list[KEYS.records] + refs.own_member_separator + refs.own_identity] : statedKey;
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

function elementAnswer(key: string, element: Readonly<Record<string, JsonValue>>): Answer {
  const forms = Object.keys(element);
  const form = forms.length === 1 ? forms[0] : undefined;
  if (form === refs.element_forms.match && isObject(element[form]) && Object.keys(element[form]).length > 0) return { match: element[form] as Readonly<Record<string, JsonValue>> };
  if ((form === refs.element_forms.id || form === refs.element_forms.token) && typeof element[form] === "string" && element[form].length > 0) return { [form]: element[form] };
  return formInvalid(key, reasons.identity_forms);
}

export function answerToken(key: string, answer: Answer): string {
  if (answer.token === undefined) formInvalid(key, reasons.token_form);
  return answer.token;
}

export function conditionToken(key: string, answer: Answer, condition: ListCondition, perRecord: boolean) {
  const token = answerToken(key, answer);
  const resource = condition[KEYS.resource];
  if (condition[KEYS.compare] !== compareModes.identity || resource === undefined || isGapResource(resource)) formInvalid(key, reasons.token_no_list);
  if (perRecord) formInvalid(key, reasons.token_per_record);
  return { token, resource_step: key, resource_operation: resource[KEYS.operation] };
}

const reusableStates: readonly InputState[] = [states.stated, states.set, states.each, states.same_as, states.supplied_by_step];

export function checkSameAsTarget(key: string, target: PlanInput | undefined, compatible: boolean, candidates: () => readonly string[]): void {
  if (compatible && target !== undefined && target.kind === valueKinds.identity && target.ref !== key && reusableStates.includes(target.state)) return;
  formInvalid(key, reasons.same_as_target + candidates().join(texts.list_separator));
}

export function selectSpec(key: string, answer: Answer, source: IdentitySource, listFor: ListForIdentity): SelectSpec {
  if (answer.token !== undefined) {
    return { step: key, token: answerToken(key, answer) };
  }
  if (answer.id !== undefined) {
    return { step: key, id: answer.id };
  }
  const allowed = new Map<string, string>();
  for (const entry of source[KEYS.match_on]) allowed.set(shortMember(source[KEYS.records], entry), entry);
  for (const entry of source[KEYS.select_by] ?? []) allowed.set(shortMember(source[KEYS.records], entry[KEYS.member]), entry[KEYS.member]);
  const typed = typedMatch(listFor(source)?.[KEYS.conditions] ?? [], source[KEYS.records]);
  for (const entry of typed) if (!allowed.has(shortMember(source[KEYS.records], entry.member))) allowed.set(shortMember(source[KEYS.records], entry.member), entry.member);
  const match: Record<string, JsonValue> = {};
  for (const [name, value] of Object.entries(answer.match ?? {})) {
    const full = allowed.get(name);
    if (full === undefined) formInvalid(key, reasons.match_members + [...allowed.keys()].join(texts.list_separator));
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
    if (answer.set !== wholeSet && !("where" in answer.set)) formInvalid(key, reasons.set_not_allowed);
    if (member[KEYS.many]?.[KEYS.fill] === manyFills.named) formInvalid(key, reasons.named_only);
    return { kind: bindings.set, where: answer.set === wholeSet ? undefined : answer.set.where };
  }
  const single = answer.match !== undefined || answer.id !== undefined || answer.token !== undefined;
  const each = answer.elements !== undefined ? answer.elements.map((element) => elementAnswer(key, element)) : member[KEYS.many] !== undefined && single && !member[KEYS.member].includes(sourcesConfig.addresses.array_marker) ? [answer] : undefined;
  if (each !== undefined) {
    if (member[KEYS.many] === undefined) formInvalid(key, reasons.each_not_allowed);
    const elements = each.map((element) => selectSpec(key, element, source, listFor));
    return { kind: bindings.each, elements };
  }
  if (!single) formInvalid(key, reasons.identity_forms);
  return { kind: bindings.select, ...selectSpec(key, answer, source, listFor) };
}

export function conditionSelection(conditionRef: string, given: JsonValue, resource: IdentitySource, condition: ListCondition, listFor: ListForIdentity): SelectSpec {
  if (given === null || typeof given !== "object" || Array.isArray(given)) formInvalid(conditionRef, reasons.identity_forms);
  const named = new Set([...resource[KEYS.match_on], ...(resource[KEYS.select_by] ?? []).map((entry) => entry[KEYS.member])].map((member) => shortMember(resource[KEYS.records], member)));
  if (!Object.hasOwn(given, refs.element_forms.match) && !Object.keys(given).every((key) => named.has(key))) formInvalid(conditionRef, interleave(reasons.where_identity_forms, [formsFor(condition[KEYS.compare]).join(texts.list_separator), [...named].join(texts.list_separator)]));
  const nested: Answer = { ...(Object.hasOwn(given, refs.element_forms.match) ? { match: (given as JsonObject)[refs.element_forms.match] as Readonly<Record<string, JsonValue>> } : { match: given }) };
  return selectSpec(conditionRef, nested, resource, listFor);
}

function matchAs(source: IdentitySource, list: ListEntry | undefined): JsonObject {
  const known = new Set([...source[KEYS.match_on], ...(source[KEYS.select_by] ?? []).map((entry) => entry[KEYS.member])]);
  const typed = typedMatch(list?.[KEYS.conditions] ?? [], source[KEYS.records]).filter((entry) => !known.has(entry.member));
  if (!typed.length) return {};
  const by: Record<string, string[]> = {};
  for (const entry of typed) (by[entry.compare] ??= []).push(shortMember(source[KEYS.records], entry.member));
  return { match_also: { ...by, says: texts.match_also_says } };
}

function recordRules(source: IdentitySource, rules: RecordRules): JsonObject {
  const says = [
    ...(rules[KEYS.requires] ?? []).map((rule) => interleave(texts.records_required, [shortMember(source[KEYS.records], rule[KEYS.member]), JSON.stringify(rule[KEYS.values])])),
    ...(rules[KEYS.excludes] ?? []).map((rule) => interleave(texts.records_excluded, [shortMember(source[KEYS.records], rule[KEYS.member]), JSON.stringify(rule[KEYS.values])])),
  ];
  return { says, reason: rules[KEYS.reason], effect: texts.records_effect };
}

export function identityQuestion(context: StepContext, member: ValueMember, source: IdentitySource, facts: QuestionFacts): Question {
  const { list, candidates, listed } = facts;
  const narrow = (source[KEYS.select_by] ?? []).map((entry, index) => {
    const meanings = list?.[KEYS.conditions].find((condition) => condition[KEYS.member] === entry[KEYS.member])?.[KEYS.meanings];
    return { member: shortMember(source[KEYS.records], entry[KEYS.member]), ...enumChoicesView(facts.enumChoices[index]!), ...(meanings === undefined ? {} : { meanings: namesOf(meanings) }) };
  });
  const many = member[KEYS.many];
  const maxItems = many?.[KEYS.max_items];
  const rules = member[KEYS.records];
  return {
    ref: ref(context.key, member[KEYS.member]), kind: valueKinds.identity,
    ask: interleave(many !== undefined ? texts.identity_set_ask : texts.identity_ask, [listLabel(source), inputLabel(context, member[KEYS.member])]),
    why: inputReason(context),
    answer_forms: {
      match: matchNames(source),
      ...(narrow.length ? { narrow_by: narrow } : {}),
      ...matchAs(source, list),
      id: shortMember(source[KEYS.records], source[KEYS.identity]),
      set: { ...(listed === undefined ? { conditions: [] } : { conditions_in: listed }), ...(many === undefined ? {} : { fills_list: true, ...(maxItems === undefined ? {} : { max_items_per_request: maxItems }) }) },
      ...(many !== undefined ? { each: true } : {}),
      ...(candidates.length ? { same_as: candidates } : {}),
      ...(rules === undefined ? {} : { records_not_taken: recordRules(source, rules) }),
    },
  };
}

export function lookupQuestion(context: StepContext, member: ValueMember, kind: JsonValue, source: IdentitySource): Question {
  const key = ref(context.key, member[KEYS.member]);
  return {
    ref: key, kind: member[KEYS.kind], ask: interleave(texts.lookup_ask, [String(kind), inputLabel(context, member[KEYS.member]), listLabel(source)]), why: inputReason(context),
    answer_forms: { match: matchNames(source), value: true, ...(member[KEYS.gap] === undefined ? {} : { gap: member[KEYS.gap] }) },
  };
}
