import { fieldTree, interleave, isObject, requestAddress, type JsonObject, type JsonValue } from "@spotultra/server-core";
import { wholeSet } from "./codes.js";
import { planningConfig } from "./config.js";
import { answerRefusal } from "./refused-answers.js";
import { AnswerRefusal, PlanRefusal, type Answer, type FileAnswer, type Goal, type ListChild, type PlanRequest, type ReturnedField } from "./types.js";

const { answers: names, errors, limits, refs } = planningConfig;
type AnswerMode = "match" | "id" | "token" | "set" | "each" | "same_as" | "value" | "branch" | "from_record" | "file" | "returned";
const forms = { ...names.modes, ...refs.element_forms, file: refs.file_key } as { readonly [K in AnswerMode]: K };
const modes: readonly AnswerMode[] = [forms.match, forms.id, forms.token, forms.set, forms.each, forms.same_as, forms.value, forms.branch, forms.from_record, forms.file, forms.returned];
const fields = errors.fields;
const requestNames = names.request;
const expandFields: readonly string[] = Object.values(names.expand);

type SelectedSet = Extract<NonNullable<Answer["set"]>, string | { readonly where: unknown }>;

export function setWhere(set: Answer["set"]): Readonly<Record<string, JsonValue>> | undefined {
  const stated: Readonly<Record<string, unknown>> | undefined = isObject(set) ? set : undefined;
  const where = stated?.[names.set_forms.where];
  return isObject(where) ? where : undefined;
}

export function selectedSet(set: Answer["set"]): set is SelectedSet {
  return set === wholeSet || setWhere(set) !== undefined;
}

export function requestInvalid(field: string, detail: string): never {
  throw new PlanRefusal(errors.request_invalid.code, interleave(errors.request_invalid.parts, [field, detail]));
}

export function formInvalid(ref: string, says: string, facts: JsonObject = {}, restsOn?: string): never {
  throw answerRefusal({ refs: [ref], says, facts, ...(restsOn === undefined ? {} : { rests_on: restsOn }) });
}

export function branchConflict(refs: readonly string[]): never {
  throw answerRefusal({ refs, says: errors.reasons.branch_conflict, facts: {} });
}

export function offeredMembers(names: readonly string[], prefix?: string): JsonObject {
  return names.length === 0 ? {} : { [refs.replies.members]: fieldTree(names, prefix) };
}

export type Invalid = (reason: string, details?: JsonObject) => never;

export function conditionInvalid(ref: string, member: string): Invalid {
  return (reason, details) => formInvalid(ref, reason, { [refs.replies.member]: member, ...details });
}

function filled(text: string): boolean {
  return text.trim().length > 0;
}

function scalarRecord(value: unknown, ref: string): Readonly<Record<string, JsonValue>> {
  if (!isObject(value) || Object.keys(value).length === 0) formInvalid(ref, errors.reasons.answer_forms);
  return value;
}

function returnedField(raw: unknown, ref: string): ReturnedField {
  const { [names.returned.step]: step, [names.returned.member]: member, ...others } = isObject(raw) ? raw : {};
  if (typeof step !== "string" || typeof member !== "string" || !filled(step) || !filled(member) || Object.keys(others).length) formInvalid(ref, errors.reasons.returned_form);
  return { step, member };
}

export function fileAnswer(raw: unknown, ref: string): FileAnswer {
  if (typeof raw === "string") {
    if (!filled(raw)) formInvalid(ref, errors.reasons.answer_blank);
    return { path: raw };
  }
  const { [refs.path_key]: path, [refs.fill_key]: fill, ...others } = isObject(raw) ? raw : {};
  if (typeof path !== "string" || !filled(path) || !isObject(fill) || Object.keys(fill).length === 0 || Object.keys(others).length || !Object.keys(fill).every(filled)) formInvalid(ref, errors.reasons.file_form);
  return { path, fill: Object.fromEntries(Object.entries(fill).map(([text, field]) => [text, returnedField(field, ref)])) };
}

function namesInput(ref: string): boolean {
  return requestAddress(ref.slice(ref.lastIndexOf(refs.separator) + refs.separator.length)) !== undefined;
}

function parseAnswer(value: unknown, ref: string): Answer {
  if (value !== undefined && value !== null && !isObject(value) && namesInput(ref)) return Object.freeze({ raw: value as JsonValue });
  if (!isObject(value)) formInvalid(ref, errors.reasons.answer_forms);
  const present = modes.filter((mode) => Object.hasOwn(value, mode));
  if (present.length !== 1) formInvalid(ref, errors.reasons.answer_forms);
  const mode = present[0]!;
  const answer: { -readonly [key in keyof Answer]: Answer[key] } = {};
  const raw = value[mode];
  switch (mode) {
    case forms.match: answer.match = scalarRecord(raw, ref); break;
    case forms.id: case forms.token: case forms.same_as:
      if (typeof raw !== "string" || raw.length === 0) formInvalid(ref, errors.reasons.answer_forms);
      if (!filled(raw)) formInvalid(ref, errors.reasons.answer_blank);
      answer[mode] = raw;
      break;
    case forms.file: answer.file = fileAnswer(raw, ref); break;
    case forms.returned: answer.returned = returnedField(raw, ref); break;
    case forms.set: {
      const where = isObject(raw) ? raw[names.set_forms.where] : undefined;
      const folder = isObject(raw) ? raw[names.set_forms.folder] : undefined;
      const files = isObject(raw) ? raw[names.set_forms.files] : undefined;
      if (raw === wholeSet) answer.set = wholeSet;
      else if (isObject(raw) && isObject(where) && Object.keys(raw).length === 1) answer.set = { where };
      else if (isObject(raw) && typeof folder === "string" && folder.length > 0 && Object.keys(raw).length === 1) answer.set = { folder };
      else if (isObject(raw) && Array.isArray(files) && files.length > 0 && files.every((path) => typeof path === "string" && path.length > 0) && Object.keys(raw).length === 1) answer.set = { files: files as string[] };
      else formInvalid(ref, errors.reasons.set_not_allowed);
      const paths = typeof folder === "string" ? [folder] : Array.isArray(files) ? files.filter((path): path is string => typeof path === "string") : [];
      if (!paths.every(filled)) formInvalid(ref, errors.reasons.answer_blank);
      break;
    }
    case forms.each:
      if (!Array.isArray(raw) || raw.length === 0 || !raw.every((element) => isObject(element) && Object.keys(element).length > 0)) formInvalid(ref, errors.reasons.each_not_allowed);
      answer.elements = raw as Readonly<Record<string, JsonValue>>[];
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
    default: formInvalid(ref, errors.reasons.answer_forms);
  }
  return Object.freeze(answer);
}

function parseGoal(value: unknown): Goal {
  if (!isObject(value)) requestInvalid(requestNames.goal, errors.reasons.goal_form);
  const operations = value[names.goal.operations];
  if (!Array.isArray(operations) || operations.length === 0 || operations.some((id) => typeof id !== "string")) requestInvalid(fields.operations, errors.reasons.goal_form);
  return Object.freeze({ operations: Object.freeze([...operations as string[]]) });
}

function parseExpand(value: unknown): readonly ListChild[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length === 0 || value.length > limits.max_expand) requestInvalid(requestNames.expand, errors.reasons.expand_form);
  return Object.freeze(value.map((entry): ListChild => {
    const list = isObject(entry) ? entry[names.expand.list] : undefined;
    const child = isObject(entry) ? entry[names.expand.child] : undefined;
    if (!isObject(entry) || Object.keys(entry).some((key) => !expandFields.includes(key)) || typeof list !== "string" || typeof child !== "string" || !list || !child) requestInvalid(requestNames.expand, errors.reasons.expand_form);
    return Object.freeze({ list, child });
  }));
}

export function parsePlanRequest(value: unknown): PlanRequest {
  if (!isObject(value)) requestInvalid(requestNames.goal, errors.reasons.goal_form);
  const goal = parseGoal(value[requestNames.goal]);
  const raw = value[requestNames.answers] ?? {};
  if (!isObject(raw)) requestInvalid(requestNames.answers, errors.reasons.answers_form);
  const answers: Record<string, Answer> = {};
  const refused: AnswerRefusal[] = [];
  for (const [key, entry] of Object.entries(raw)) {
    try { answers[key] = parseAnswer(entry, key); } catch (error) {
      if (!(error instanceof AnswerRefusal)) throw error;
      refused.push(error);
    }
  }
  const expand = parseExpand(value[requestNames.expand]);
  const lists = value[requestNames.lists];
  if (lists !== undefined && typeof lists !== "boolean") requestInvalid(requestNames.lists, errors.reasons.lists_form);
  return Object.freeze({ goal, answers: Object.freeze(answers), refused: Object.freeze(refused), ...(expand === undefined ? {} : { expand }), ...(lists === true ? { lists } : {}) });
}

function answerRequest(answer: Answer): JsonValue {
  const { elements, file, raw, ...stated } = answer;
  if (raw !== undefined) return raw;
  return { ...stated as unknown as JsonObject, ...(file === undefined ? {} : { [forms.file]: file.fill === undefined ? file.path : file as unknown as JsonValue }), ...(elements === undefined ? {} : { [forms.each]: elements as unknown as JsonValue }) };
}

export function statedAnswers(request: Pick<PlanRequest, "answers" | "refused">): Readonly<Record<string, Answer>> {
  const [refused] = request.refused;
  if (refused !== undefined) throw refused;
  for (const [ref, answer] of Object.entries(request.answers)) if (answer.raw !== undefined) formInvalid(ref, errors.reasons.answer_forms);
  return request.answers;
}

export function requestAnswers(answers: Readonly<Record<string, Answer>>): JsonObject {
  return Object.fromEntries(Object.entries(answers).map(([ref, answer]) => [ref, answerRequest(answer)]));
}

export function refuse(entry: { readonly code: string; readonly parts: readonly string[] }, values: readonly string[], details?: JsonObject): never {
  throw new PlanRefusal(entry.code, interleave(entry.parts, values), details);
}
