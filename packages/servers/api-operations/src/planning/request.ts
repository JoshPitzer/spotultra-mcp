import { interleave, isObject, type JsonObject, type JsonValue } from "@spotultra/server-core";
import { provenances as provenanceCodes, wholeSet } from "./codes.js";
import { planningConfig } from "./config.js";
import { PlanRefusal, type Answer, type Goal, type PlanRequest, type Provenance } from "./types.js";

const { answers: names, errors, limits, refs } = planningConfig;
const provenances: readonly Provenance[] = Object.values(provenanceCodes);
type AnswerMode = "match" | "id" | "token" | "set" | "each" | "same_as" | "value" | "branch" | "from_record" | "file";
const forms = { ...names.modes, ...refs.element_forms, file: refs.file_key } as { readonly [K in AnswerMode]: K };
const modes: readonly AnswerMode[] = [forms.match, forms.id, forms.token, forms.set, forms.each, forms.same_as, forms.value, forms.branch, forms.from_record, forms.file];
const fields = errors.fields;
const requestNames = names.request;

function invalid(field: string, detail: string): never {
  throw new PlanRefusal(errors.request_invalid.code, interleave(errors.request_invalid.parts, [field, detail]));
}

export function formInvalid(ref: string, reason: string, details?: JsonObject): never {
  throw new PlanRefusal(errors.form_invalid.code, interleave(errors.form_invalid.parts, [ref, reason]), details);
}

function said(value: unknown, ref: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.trim().length === 0 || Buffer.byteLength(value) > limits.max_said_bytes) formInvalid(ref, errors.reasons.said_form);
  return value;
}

function scalarRecord(value: unknown, ref: string): Readonly<Record<string, JsonValue>> {
  if (!isObject(value) || Object.keys(value).length === 0) formInvalid(ref, errors.reasons.identity_forms);
  return value;
}

function parseAnswer(value: unknown, ref: string, nested: boolean): Answer {
  if (!isObject(value)) formInvalid(ref, errors.reasons.identity_forms);
  const from = value[names.from];
  if (typeof from !== "string" || !provenances.includes(from as Provenance)) formInvalid(ref, errors.reasons.identity_forms);
  const present = modes.filter((mode) => Object.hasOwn(value, mode));
  if (present.length !== 1) formInvalid(ref, errors.reasons.identity_forms);
  const mode = present[0]!;
  const answer: { -readonly [key in keyof Answer]: Answer[key] } = { from: from as Provenance };
  const text = said(value[names.said], ref);
  if (text !== undefined) answer.said = text;
  const raw = value[mode];
  switch (mode) {
    case forms.match: answer.match = scalarRecord(raw, ref); break;
    case forms.id: case forms.token: case forms.same_as: case forms.file:
      if (typeof raw !== "string" || raw.length === 0) formInvalid(ref, errors.reasons.identity_forms);
      answer[mode] = raw;
      break;
    case forms.set: {
      if (nested) formInvalid(ref, errors.reasons.set_not_allowed);
      const where = isObject(raw) ? raw[names.set_forms.where] : undefined;
      const folder = isObject(raw) ? raw[names.set_forms.folder] : undefined;
      const files = isObject(raw) ? raw[names.set_forms.files] : undefined;
      if (raw === wholeSet) answer.set = wholeSet;
      else if (isObject(raw) && isObject(where) && Object.keys(raw).length === 1) answer.set = { where };
      else if (isObject(raw) && typeof folder === "string" && folder.length > 0 && Object.keys(raw).length === 1) answer.set = { folder };
      else if (isObject(raw) && Array.isArray(files) && files.length > 0 && files.every((path) => typeof path === "string" && path.length > 0) && Object.keys(raw).length === 1) answer.set = { files: files as string[] };
      else formInvalid(ref, errors.reasons.set_not_allowed);
      break;
    }
    case forms.each:
      if (nested || !Array.isArray(raw) || raw.length === 0) formInvalid(ref, errors.reasons.each_not_allowed);
      if (raw.every((element) => isObject(element) && Object.keys(element).length > 0 && !Object.hasOwn(element, names.from))) { answer.elements = raw as Readonly<Record<string, JsonValue>>[]; break; }
      answer.each = raw.map((element) => parseAnswer(element, ref, true));
      if (answer.each.some((element) => element.match === undefined && element.id === undefined && element.token === undefined)) formInvalid(ref, errors.reasons.identity_forms);
      break;
    case forms.value: answer.value = raw ?? null; break;
    case forms.branch: answer.branch = raw ?? null; break;
    case forms.from_record: {
      const set = isObject(raw) ? raw[names.from_record.set] : undefined;
      const member = isObject(raw) ? raw[names.from_record.member] : undefined;
      if (!isObject(raw) || typeof set !== "string" || typeof member !== "string") formInvalid(ref, errors.reasons.from_record_target);
      answer.from_record = { set, member };
      break;
    }
    default: formInvalid(ref, errors.reasons.identity_forms);
  }
  return Object.freeze(answer);
}

function parseGoal(value: unknown): Goal {
  if (!isObject(value)) invalid(requestNames.goal, errors.reasons.goal_form);
  const operations = value[names.goal.operations];
  if (!Array.isArray(operations) || operations.length === 0 || operations.length > limits.max_goal_operations || operations.some((id) => typeof id !== "string")) invalid(fields.operations, errors.reasons.goal_form);
  const need = value[names.goal.need];
  const needSaid = isObject(need) && Object.keys(need).length === 1 ? said(need[names.said], fields.need) : undefined;
  if (needSaid === undefined) invalid(fields.need, errors.reasons.said_form);
  return Object.freeze({ operations: Object.freeze([...operations as string[]]), need: { said: needSaid } });
}

export function parsePlanRequest(value: unknown): PlanRequest {
  if (!isObject(value)) invalid(requestNames.goal, errors.reasons.goal_form);
  const goal = parseGoal(value[requestNames.goal]);
  const raw = value[requestNames.answers] ?? {};
  if (!isObject(raw) || Object.keys(raw).length > limits.max_answers) invalid(requestNames.answers, errors.reasons.answers_form);
  const answers: Record<string, Answer> = {};
  for (const [key, entry] of Object.entries(raw)) answers[key] = parseAnswer(entry, key, false);
  return Object.freeze({ goal, answers: Object.freeze(answers) });
}

export function requireSaid(answer: Answer, ref: string): string {
  if (answer.from === provenanceCodes.client) throw new PlanRefusal(errors.from_client.code, interleave(errors.from_client.parts, [ref]));
  if (answer.said === undefined) throw new PlanRefusal(errors.said_required.code, interleave(errors.said_required.parts, [ref]));
  return answer.said;
}

export function fragmentNotStated(ref: string): never {
  throw new PlanRefusal(errors.fragment_not_in_said.code, interleave(errors.fragment_not_in_said.parts, [ref]));
}

export function notStated(ref: string): never {
  throw new PlanRefusal(errors.not_in_said.code, interleave(errors.not_in_said.parts, [ref]));
}

export function refuse(entry: { readonly code: string; readonly parts: readonly string[] }, values: readonly string[]): never {
  throw new PlanRefusal(entry.code, interleave(entry.parts, values));
}
