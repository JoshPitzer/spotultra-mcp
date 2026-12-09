import { KEYS, interleave, isArrayMember, isUnder, memberName, pattern, requestAddress, type JsonValue, type ValueMember } from "@spotultra/server-core";
import { valueKinds } from "./codes.js";
import { planningConfig } from "./config.js";
import { formInvalid } from "./request.js";
import { ref, type StepContext } from "./step-context.js";
import type { Question } from "./types.js";

const { errors, refs, texts } = planningConfig;
const reasons = errors.reasons;

export function inputReason(context: StepContext): string {
  if (context.consumer === undefined) return goalReason(context.operation.id, context.operation.name);
  return interleave(texts.why_supplier, [context.operation.id, context.operation.name, context.consumer]);
}

export function inputLabel(context: StepContext, member: string): string {
  const path = requestAddress(member)?.path ?? memberName(member);
  return interleave(texts.input_label, [path.length ? path : texts.whole_body_label, context.operation.name]);
}

export function personQuestion(context: StepContext, member: ValueMember, why?: string): Question {
  const credential = context.form.credential?.(member[KEYS.member]);
  const instruction = credential === undefined ? undefined : context.form.credentialInstruction?.(member[KEYS.member]);
  const personForm = member[KEYS.form];
  const accepts = member[KEYS.accepts];
  return {
    ref: ref(context.key, member[KEYS.member]), kind: member[KEYS.kind],
    ask: credential !== undefined ? interleave(texts.credential_ask, [inputLabel(context, member[KEYS.member])]) : interleave(texts.person_ask, [inputLabel(context, member[KEYS.member])]) + (personForm === undefined ? "" : interleave(texts.person_ask_form, [personForm[KEYS.evidence]])), why: why ?? inputReason(context),
    answer_forms: {
      value: true,
      ...(credential === undefined ? {} : { credential }),
      ...(instruction === undefined ? {} : { credential_instruction: instruction }),
      ...(context.form.sqlToken?.(member[KEYS.member]) === undefined ? {} : { sql_token: { marker: context.form.sqlToken(member[KEYS.member])!.marker, says: context.form.sqlToken(member[KEYS.member])!.says } }),
      ...(takesFile(context, member) ? { file: texts.file_says } : {}),
      ...(takesFileSet(context, member) ? { set_of_files: texts.file_set_says } : {}),
      ...(personForm === undefined ? {} : { form: { ...personForm } }),
      ...(member[KEYS.existing] === undefined ? {} : { existing: member[KEYS.existing] }),
      ...(accepts === undefined ? {} : { accepts: accepts.map((entry) => ({ ...entry })) }),
      ...(member[KEYS.kind] === valueKinds.gap && member[KEYS.gap] !== undefined ? { gap: member[KEYS.gap] } : {}),
    },
  };
}

export function takesFile(context: StepContext, member: ValueMember): boolean {
  const content = (context.loaded.document[KEYS.content] ?? []).some((entry) => isUnder(member[KEYS.member], entry[KEYS.input]) && !context.loaded.document[KEYS.members].some((other) => other[KEYS.encoded] !== undefined && isUnder(other[KEYS.member], entry[KEYS.input])));
  return member[KEYS.kind] === valueKinds.person && member[KEYS.existing] === undefined && member[KEYS.accepts] === undefined && requestAddress(member[KEYS.member])?.section === refs.body_section && (context.form.fileBytes?.(member[KEYS.member]) === true || context.form.longText?.(member[KEYS.member]) === true && (member[KEYS.encoded] !== undefined || content));
}

export function takesFileSet(context: StepContext, member: ValueMember): boolean {
  return context.goalIndex !== undefined && !isArrayMember(member[KEYS.member]) && takesFile(context, member);
}

export function checkAccepted(member: ValueMember, key: string, stated: readonly JsonValue[]): void {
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

export function checkValue(context: StepContext, member: ValueMember, key: string, value: JsonValue, remedy = ""): void {
  const violations = context.form.violations?.(member[KEYS.member], value) ?? [];
  if (!violations.length) return;
  const says: Readonly<Record<string, readonly string[]>> = reasons.value_violations;
  const sentences = violations.map((violation) => interleave(says[violation.bound ?? violation.code] ?? says.other!, [violation.expected ?? violation.bound ?? violation.code]));
  const stated = sentences.join(texts.list_separator);
  const credential = context.form.credential?.(member[KEYS.member]) !== undefined;
  if (!credential && !violations.some((violation) => violation.withheld === true)) formInvalid(key, interleave(reasons.value_contract, [JSON.stringify(value), stated]) + remedy);
  formInvalid(key, interleave(credential ? reasons.credential_contract : reasons.value_withheld, [stated]) + remedy, { violations: violations.map((violation) => ({ ref: key, code: violation.code })) });
}

export function goalReason(operation: string, name: string): string {
  return interleave(texts.why_goal, [operation, name]);
}
