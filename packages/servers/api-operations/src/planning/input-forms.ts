import { KEYS, interleave, isArrayMember, isUnder, memberName, pattern, requestAddress, requestsConfig, shared, type FixedSource, type JsonObject, type JsonValue, type ValueMember } from "@spotultra/server-core";
import { valueKinds } from "./codes.js";
import { planningConfig } from "./config.js";
import { formInvalid, offeredMembers } from "./request.js";
import { ref, type StepContext } from "./step-context.js";
import type { PlanningForm, Question, Remedy, ValueViolation } from "./types.js";
import { blank, mapAllowedValue } from "./words.js";

const { errors, refs, texts } = planningConfig;
const reasons = errors.reasons;
const noRemedy: Remedy = { says: "", members: [] };

export function inputReason(context: StepContext): string {
  if (context.consumer === undefined) return goalReason(context.operation.id, context.operation.name);
  return interleave(texts.why_supplier, [context.operation.id, context.operation.name, context.consumer]);
}

export function inputLabel(context: StepContext, member: string): string {
  const path = requestAddress(member)?.path ?? memberName(member);
  return interleave(texts.input_label, [path.length ? path : texts.whole_body_label, context.operation.name]);
}

export interface PersonPrompt {
  readonly ask?: string;
  readonly note?: string;
  readonly forms?: JsonObject;
}

function gapAsk(context: StepContext, member: ValueMember): string | undefined {
  return member[KEYS.kind] === valueKinds.gap ? interleave(texts.gap_external_ask, [inputLabel(context, member[KEYS.member]), member[KEYS.gap] ?? ""]) : undefined;
}

function personAsk(context: StepContext, member: ValueMember, prompt: PersonPrompt | undefined): string {
  return prompt?.ask ?? gapAsk(context, member) ?? interleave(texts.person_ask, [inputLabel(context, member[KEYS.member])]);
}

function personNote(context: StepContext, member: ValueMember, prompt: PersonPrompt | undefined, credentialAsk: string | undefined): JsonObject {
  const note = credentialAsk ?? prompt?.note ?? (prompt?.ask === undefined ? gapAsk(context, member) : undefined);
  return note === undefined ? {} : { note };
}

function greatestLength(form: Pick<PlanningForm, "taken">, member: string): number | undefined {
  return form.taken(member)?.max_length;
}

export function statesForm(context: StepContext, member: ValueMember): boolean {
  return greatestLength(context.form, member[KEYS.member]) !== undefined || member[KEYS.form]?.named !== undefined;
}

export function longestText(form: Pick<PlanningForm, "taken">, member: string): JsonObject {
  const longest = greatestLength(form, member);
  return longest === undefined ? {} : { [refs.form_view.max_length]: longest };
}

export function personQuestion(context: StepContext, member: ValueMember, why?: string, prompt?: PersonPrompt): Question {
  const credential = context.form.credential(member[KEYS.member]);
  const instruction = credential === undefined ? undefined : context.form.credentialInstruction(member[KEYS.member]);
  const personForm = member[KEYS.form];
  const accepts = member[KEYS.accepts];
  const credentialAsk = credential === undefined ? undefined : interleave(texts.credential_ask, [inputLabel(context, member[KEYS.member])]);
  return {
    ref: ref(context.key, member[KEYS.member]), kind: member[KEYS.kind],
    ask: credentialAsk ?? personAsk(context, member, prompt) + (personForm === undefined ? "" : interleave(texts.person_ask_form, [personForm[KEYS.evidence]])), why: why ?? inputReason(context),
    ...personNote(context, member, prompt, credentialAsk),
    answer_forms: {
      ...prompt?.forms,
      value: true,
      ...(credential === undefined ? {} : { [refs.replies.credential]: credential }),
      ...(instruction === undefined ? {} : { [refs.replies.credential_instruction]: instruction }),
      ...(context.form.sqlToken(member[KEYS.member]) === undefined ? {} : { [refs.replies.sql_token]: { [refs.replies.marker]: context.form.sqlToken(member[KEYS.member])!.marker, says: context.form.sqlToken(member[KEYS.member])!.says } }),
      ...(takesFile(context, member) ? { file: true } : {}),
      ...(takesFileSet(context, member) ? { set_of_files: true } : {}),
      ...(personForm === undefined ? {} : { form: { ...personForm } }),
      ...longestText(context.form, member[KEYS.member]),
      ...(member[KEYS.existing] === undefined ? {} : { existing: member[KEYS.existing] }),
      ...(accepts === undefined ? {} : { [KEYS.accepts]: accepts.map((entry) => ({ ...entry })) }),
      ...(member[KEYS.kind] === valueKinds.gap && member[KEYS.gap] !== undefined ? { gap: member[KEYS.gap] } : {}),
    },
  };
}

export function isExternalGap(member: ValueMember): boolean {
  return (member[KEYS.gap] ?? "").startsWith(planningConfig.words.external_gap_prefix);
}

export function takesEachElement(member: ValueMember, source: FixedSource): boolean {
  return source[KEYS.applies_to] !== undefined || isArrayMember(member[KEYS.member]);
}

export function aloneView(member: ValueMember): JsonObject {
  const alone = member[KEYS.alone];
  return alone === undefined ? {} : { [KEYS.alone]: [...alone] };
}

export function takesFile(context: StepContext, member: ValueMember): boolean {
  const content = (context.loaded.document[KEYS.content] ?? []).some((entry) => isUnder(member[KEYS.member], entry[KEYS.input]) && !context.loaded.document[KEYS.members].some((other) => other[KEYS.encoded] !== undefined && isUnder(other[KEYS.member], entry[KEYS.input])));
  return member[KEYS.kind] === valueKinds.person && member[KEYS.existing] === undefined && member[KEYS.accepts] === undefined && requestAddress(member[KEYS.member])?.section === refs.body_section && (context.form.fileBytes(member[KEYS.member]) === true || context.form.longText(member[KEYS.member]) === true && (member[KEYS.encoded] !== undefined || content));
}

export function takesFileSet(context: StepContext, member: ValueMember): boolean {
  return context.goalIndex !== undefined && !isArrayMember(member[KEYS.member]) && takesFile(context, member);
}

function checkAccepted(member: ValueMember, key: string, stated: readonly JsonValue[]): void {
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

export function checkEncoded(member: ValueMember, key: string, value: JsonValue, given: (member: string) => JsonValue | undefined): void {
  const encoded = member[KEYS.encoded];
  const forms: Readonly<Record<string, { readonly source: string; readonly flags: string }>> = planningConfig.formats.encoded_forms;
  const governing = encoded === undefined ? undefined : given(encoded[KEYS.when][KEYS.member]);
  if (encoded === undefined || governing === undefined || !Object.hasOwn(forms, encoded[KEYS.as])) return;
  const accepted = pattern(forms[encoded[KEYS.as]]!);
  const stated = Array.isArray(value) ? value : [value];
  const applies = (index: number): boolean => mapAllowedValue(Array.isArray(governing) ? governing[index] ?? null : governing, encoded[KEYS.when][KEYS.values]) !== undefined;
  if (stated.some((entry, index) => typeof entry === "string" && applies(index) && !accepted.test(entry))) formInvalid(key, interleave(reasons.value_not_encoded, [encoded[KEYS.as]]));
}

export function checkValue(context: StepContext, member: ValueMember, key: string, value: JsonValue, remedy = noRemedy): void {
  refuseViolations(context, member, key, value, context.form.violations(member[KEYS.member], value), remedy);
}

function checkLeaves(member: ValueMember, key: string, stated: readonly JsonValue[], exact: boolean): void {
  if ((exact || member[KEYS.existing] !== undefined || member[KEYS.accepts] !== undefined) && stated.some(blank)) formInvalid(key, reasons.value_blank);
  checkAccepted(member, key, stated);
}

export function checkStated(context: StepContext, member: ValueMember, key: string, value: JsonValue, stated: readonly JsonValue[], exact: boolean, remedy?: Remedy): void {
  checkValue(context, member, key, value, remedy);
  checkLeaves(member, key, stated, exact);
}

export function checkStatedElements(context: StepContext, member: ValueMember, key: string, value: JsonValue, remedy = noRemedy): void {
  const found = (entry: JsonValue): readonly ValueViolation[] => context.form.elementViolations(member[KEYS.member], entry);
  if (Array.isArray(value)) refuseElements(context, member, key, value, found, remedy);
  else refuseViolations(context, member, key, value, found(value), remedy);
}

export function checkStatedItems(context: StepContext, member: ValueMember, key: string, stated: readonly JsonValue[], exact: boolean, remedy = noRemedy): void {
  refuseElements(context, member, key, stated, (item) => context.form.itemViolations(member[KEYS.member], item), remedy);
  checkLeaves(member, key, stated, exact);
}

function refuseElements(context: StepContext, member: ValueMember, key: string, values: readonly JsonValue[], found: (value: JsonValue) => readonly ValueViolation[], remedy: Remedy): void {
  const wrong = values.flatMap((value, index) => {
    const violations = value === null ? [] : found(value);
    return violations.length ? [{ value, violations: violations.map((violation) => ({ ...violation, at: interleave(texts.element_place, [String(index)]) + (violation.at ?? "") })) }] : [];
  });
  const [only, ...others] = wrong.map((entry) => entry.value);
  if (only !== undefined) refuseViolations(context, member, key, others.length ? [only, ...others] : only, wrong.flatMap((entry) => entry.violations), remedy);
}

function formSays(member: ValueMember, violation: ValueViolation): string | undefined {
  const { bounds } = requestsConfig.violations;
  const named = member[KEYS.form]?.named;
  if (violation.expected === undefined) return undefined;
  if (violation.bound === bounds.pattern) return named === undefined ? undefined : named + texts.list_separator + violation.expected;
  if (violation.bound !== bounds.format) return undefined;
  const described: Readonly<Record<string, string>> = planningConfig.formats.described;
  return named ?? described[violation.expected];
}

function refuseViolations(context: StepContext, member: ValueMember, key: string, value: JsonValue, violations: readonly ValueViolation[], remedy: Remedy): void {
  if (!violations.length) return;
  const says: Readonly<Record<string, readonly string[]>> = reasons.value_violations;
  const credential = context.form.credential(member[KEYS.member]) !== undefined;
  const sentences = violations.map((violation) => (violation.at === undefined || credential ? "" : interleave(reasons.value_at, [violation.at.startsWith(shared.addresses.member_separator) ? violation.at.slice(shared.addresses.member_separator.length) : violation.at])) + interleave(says[violation.bound ?? violation.code] ?? says.other!, [formSays(member, violation) ?? violation.expected ?? violation.bound ?? violation.code]));
  const stated = sentences.join(texts.list_separator);
  if (!credential && !violations.some((violation) => violation.withheld === true)) formInvalid(key, interleave(reasons.value_contract, [JSON.stringify(value), stated]) + remedy.says, offeredMembers(remedy.members));
  formInvalid(key, interleave(credential ? reasons.credential_contract : reasons.value_withheld, [stated]) + remedy.says, { violations: violations.map((violation) => ({ ref: key, code: violation.code })), ...offeredMembers(remedy.members) });
}

export function goalReason(operation: string, name: string): string {
  return interleave(texts.why_goal, [operation, name]);
}
