import { isObject, type JsonValue } from "../shared/json.js";
import { interleave } from "../sources/index.js";
import { planningConfig } from "./config.js";
import { PlanRefusal, type Answer, type Goal, type PlanRequest, type Provenance } from "./types.js";

const { errors, limits, texts } = planningConfig;
const provenances: readonly Provenance[] = ["person", "client", "run"];
type AnswerMode = "match" | "id" | "token" | "set" | "each" | "same_as" | "value" | "branch" | "from_record" | "file";
const modes: readonly AnswerMode[] = ["match", "id", "token", "set", "each", "same_as", "value", "branch", "from_record", "file"];
const fields = errors.fields;

function invalid(field: string, detail: string): never {
  throw new PlanRefusal(errors.request_invalid.code, interleave(errors.request_invalid.parts, [field, detail]));
}

export function formInvalid(ref: string, reason: string): never {
  throw new PlanRefusal(errors.form_invalid.code, interleave(errors.form_invalid.parts, [ref, reason]));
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
  const from = value.from;
  if (typeof from !== "string" || !provenances.includes(from as Provenance)) formInvalid(ref, errors.reasons.identity_forms);
  const present = modes.filter((mode) => Object.hasOwn(value, mode));
  if (present.length !== 1) formInvalid(ref, errors.reasons.identity_forms);
  const mode = present[0]!;
  const answer: { -readonly [key in keyof Answer]: Answer[key] } = { from: from as Provenance };
  const text = said(value.said, ref);
  if (text !== undefined) answer.said = text;
  const raw = value[mode];
  switch (mode) {
    case "match": answer.match = scalarRecord(raw, ref); break;
    case "id": case "token": case "same_as": case "file":
      if (typeof raw !== "string" || raw.length === 0) formInvalid(ref, errors.reasons.identity_forms);
      answer[mode] = raw;
      break;
    case "set":
      if (nested) formInvalid(ref, errors.reasons.set_not_allowed);
      if (raw === "all") answer.set = "all";
      else if (isObject(raw) && isObject(raw.where) && Object.keys(raw).length === 1) answer.set = { where: raw.where };
      else formInvalid(ref, errors.reasons.set_not_allowed);
      break;
    case "each":
      if (nested || !Array.isArray(raw) || raw.length === 0) formInvalid(ref, errors.reasons.each_not_allowed);
      if (raw.every((element) => isObject(element) && Object.keys(element).length > 0 && !Object.hasOwn(element, limits.answer_marker))) { answer.elements = raw as Readonly<Record<string, JsonValue>>[]; break; }
      answer.each = raw.map((element) => parseAnswer(element, ref, true));
      if (answer.each.some((element) => element.match === undefined && element.id === undefined && element.token === undefined)) formInvalid(ref, errors.reasons.identity_forms);
      break;
    case "value": answer.value = raw ?? null; break;
    case "branch": answer.branch = raw ?? null; break;
    case "from_record":
      if (!isObject(raw) || typeof raw.set !== "string" || typeof raw.member !== "string") formInvalid(ref, errors.reasons.from_record_target);
      answer.from_record = { set: raw.set, member: raw.member };
      break;
    default: formInvalid(ref, errors.reasons.identity_forms);
  }
  return Object.freeze(answer);
}

function parseGoal(value: unknown): Goal {
  if (!isObject(value)) invalid(fields.goal, errors.reasons.goal_form);
  const operations = value.operations;
  if (!Array.isArray(operations) || operations.length === 0 || operations.length > limits.max_goal_operations || operations.some((id) => typeof id !== "string")) invalid(fields.operations, errors.reasons.goal_form);
  const need = value.need;
  const needSaid = isObject(need) && Object.keys(need).length === 1 ? said(need.said, fields.need) : undefined;
  if (needSaid === undefined) invalid(fields.need, errors.reasons.said_form);
  return Object.freeze({ operations: Object.freeze([...operations as string[]]), need: { said: needSaid } });
}

export function parsePlanRequest(value: unknown): PlanRequest {
  if (!isObject(value)) invalid(fields.goal, errors.reasons.goal_form);
  const goal = parseGoal(value.goal);
  const raw = value.answers ?? {};
  if (!isObject(raw) || Object.keys(raw).length > limits.max_answers) invalid(fields.answers, errors.reasons.answers_form);
  const answers: Record<string, Answer> = {};
  for (const [key, entry] of Object.entries(raw)) answers[key] = parseAnswer(entry, key, false);
  return Object.freeze({ goal, answers: Object.freeze(answers) });
}

export function requireSaid(answer: Answer, ref: string): string {
  if (answer.from === "client") throw new PlanRefusal(errors.from_client.code, interleave(errors.from_client.parts, [ref]));
  if (answer.said === undefined) throw new PlanRefusal(errors.said_required.code, interleave(errors.said_required.parts, [ref]));
  return answer.said;
}

export function fragmentNotStated(ref: string): never {
  throw new PlanRefusal(errors.fragment_not_in_said.code, interleave(errors.fragment_not_in_said.parts, [ref]));
}

export function allowedNotStated(ref: string, values: readonly JsonValue[], meanings: Readonly<Record<string, readonly string[]>> | undefined): never {
  const listed = values.slice(0, limits.max_allowed_listed).map((value) => { const names = meanings?.[String(value)] ?? []; return names.length ? interleave(texts.allowed_named, [String(value), names.join(texts.name_separator)]) : String(value); });
  const rest = values.length > listed.length ? interleave(texts.allowed_more, [String(values.length - listed.length)]) : "";
  throw new PlanRefusal(errors.allowed_not_in_said.code, interleave(errors.allowed_not_in_said.parts, [ref, listed.join(texts.list_separator) + rest]), { values: [...values] as JsonValue[], ...(meanings === undefined ? {} : { meanings: Object.fromEntries(Object.entries(meanings).map(([value, names]) => [value, [...names]])) }) });
}

export function notStated(ref: string): never {
  throw new PlanRefusal(errors.not_in_said.code, interleave(errors.not_in_said.parts, [ref]));
}
