import { canonicalJson, interleave, isArrayMember, isObject, KEYS, memberName, pattern, requestsConfig, shared, type IdentitySource, type JsonValue, type ValueMember } from "@spotultra/server-core";
import { valueKinds } from "./codes.js";
import { planningConfig } from "./config.js";
import { soleForm, type Held } from "./element-answers.js";
import { matchNames } from "./identity-inputs.js";
import { elementValue } from "./input-facts.js";
import { takesFile } from "./input-forms.js";
import { formInvalid, offeredMembers } from "./request.js";
import type { StepContext } from "./step-context.js";
import type { Answer, TakenValue } from "./types.js";
import { blank } from "./words.js";

const { answers: names, errors, formats, refs } = planningConfig;
const reasons = errors.reasons;
const types = shared.contract.member_types;
const uuidText = pattern(shared.patterns.uuid);
const numberText = pattern(formats.readings.number);
const jsonPath = pattern(formats.readings.json_path);
const uncertainText = pattern(formats.readings.uncertain);
const elementForms: readonly string[] = [refs.file_key, refs.element_forms.match, names.modes.returned];
const answerForms: readonly string[] = [...Object.values(names.modes), ...Object.values(refs.element_forms), refs.file_key, refs.path_key, refs.fill_key];
const numeric: readonly string[] = [types.integer, types.number];
const composite: readonly string[] = [types.object, types.array];

function guarded({ form }: StepContext, member: string): boolean {
  return form.credential?.(member) !== undefined || form.secretInput?.(member) !== undefined || form.sqlToken?.(member) !== undefined;
}

function readNumber(taken: TakenValue, value: JsonValue): JsonValue {
  if (typeof value !== "string" || !numeric.includes(taken.type) || !numberText.test(value)) return value;
  const read = Number(value);
  return String(read) === value && (taken.type !== types.integer || Number.isSafeInteger(read)) ? read : value;
}

function oneValue(member: ValueMember, value: JsonValue): boolean {
  if (member[KEYS.kind] === valueKinds.fixed_values || typeof value !== "string") return true;
  return !uncertainText.test(value);
}

function readValue(taken: TakenValue | undefined, member: ValueMember, key: string, value: JsonValue): JsonValue {
  if (taken === undefined || value === null) return value;
  const { items } = taken;
  if (items === undefined || composite.includes(items.type)) return readNumber(taken, value);
  if (Array.isArray(value)) return value.map((entry) => readNumber(items, entry));
  if (isObject(value)) return value;
  if (oneValue(member, value)) return [readNumber(items, value)];
  const named = member[KEYS.form]?.named;
  return formInvalid(key, interleave(reasons.list_of_values, [memberName(member[KEYS.member]), named === undefined ? "" : interleave(reasons.in_form, [named])]));
}

function wrongType(context: StepContext, member: string, value: JsonValue): boolean {
  return (context.form.violations?.(member, value) ?? []).some((violation) => violation.code === requestsConfig.violations.codes.wrong_type);
}

function readStated(context: StepContext, member: ValueMember, key: string, answer: Answer, value: JsonValue): Answer {
  const name = member[KEYS.member];
  if (isArrayMember(name) || !wrongType(context, name, value)) return answer;
  const read = readValue(context.form.taken?.(name), member, key, value);
  return wrongType(context, name, read) ? answer : { ...answer, value: read, word: value };
}

export function readAnswer(context: StepContext, member: ValueMember, key: string, answer: Answer): Answer {
  const { raw } = answer;
  const given = raw ?? answer.value;
  const name = member[KEYS.member];
  if (given === undefined) return answer;
  if (member[KEYS.kind] === valueKinds.identity) {
    const taken = context.form.taken?.(name);
    if (typeof given === "string" && uuidText.test(given) && (taken?.items ?? taken)?.format === shared.formats.names.uuid) return { id: given };
    return raw === undefined ? answer : formInvalid(key, reasons.record_forms, offeredMembers(matchNames(member[KEYS.source] as IdentitySource)));
  }
  const closed = guarded(context, name);
  if (raw !== undefined && !closed && blank(raw)) formInvalid(key, reasons.value_blank);
  if (raw !== undefined && (closed || member[KEYS.lookup] !== undefined || takesFile(context, member))) formInvalid(key, reasons.value_required);
  const stated = raw === undefined ? answer : { value: raw };
  return closed ? stated : readStated(context, member, key, stated, given);
}

export function readList(key: string, members: readonly string[], answer: Answer): Answer {
  const given = answer.raw ?? answer.value;
  const elements = Array.isArray(given) ? given : [given];
  if (elements.length > 0 && elements.every((element) => isObject(element) && Object.keys(element).length > 0)) return { elements: elements as Answer["elements"] & object };
  return answer.elements === undefined ? formInvalid(key, reasons.list_form, offeredMembers(members)) : answer;
}

function whole(value: JsonValue): boolean {
  if (typeof value === "number") return !Number.isInteger(value) || Number.isSafeInteger(value);
  return value === null || typeof value !== "object" || Object.values(value).every(whole);
}

interface ReadElements {
  readonly values: readonly Held[];
  readonly word?: JsonValue;
  readonly shown?: string;
}

function isContent(value: JsonValue): boolean {
  const sole = soleForm(value);
  if (typeof sole?.raw === "string" && formats.readings.wrappers.includes(sole.form)) return false;
  if (Array.isArray(value)) return value.length > 0;
  return isObject(value) && Object.keys(value).some((key) => !answerForms.includes(key));
}

export function readElements(context: StepContext, member: ValueMember, key: string, name: string, elements: NonNullable<Answer["elements"]>): ReadElements {
  const encoding = member[KEYS.encoded]?.[KEYS.as];
  const taken = guarded(context, member[KEYS.member]) || member[KEYS.kind] === valueKinds.fixed_values ? undefined : context.form.taken?.(member[KEYS.member]);
  let converted = false;
  const written: JsonValue[] = [];
  const stated = elements.map((element) => elementValue(element, name) as JsonValue | undefined);
  const values = elements.map((element, index) => {
    const value = stated[index];
    const sole = value === undefined ? undefined : soleForm(value);
    if (value === undefined || elementForms.includes(sole?.form ?? "")) return value;
    if (encoding === undefined || value === null || typeof value !== "object") {
      const read = readValue(taken, member, key, value);
      converted ||= canonicalJson(read) !== canonicalJson(value);
      return read;
    }
    if (sole?.form === names.modes.value && typeof sole.raw === "string") return sole.raw;
    if (!isContent(value)) formInvalid(key, reasons.object_unclear);
    const path = elementValue(element, refs.path_key);
    if (typeof path !== "string" || !jsonPath.test(path) || !whole(value)) formInvalid(key, reasons.object_content);
    written.push(path);
    return Buffer.from(JSON.stringify(value)).toString(encoding as BufferEncoding);
  });
  if (written.length) return { values, word: written.length > 1 ? key : written, shown: formats.readings.written };
  return { values, ...(converted ? { word: stated.map((value) => value ?? null) } : {}) };
}
