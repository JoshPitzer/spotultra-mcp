import { isObject, type JsonObject, type JsonValue } from "@spotultra/server-core";
import { questionKinds } from "./codes.js";
import { planningConfig } from "./config.js";
import type { MemberForms, Question } from "./types.js";

const { answers: names, refs } = planningConfig;

export function branchMembers(branch: JsonValue): string[] {
  return isObject(branch) && Array.isArray(branch.members) ? branch.members.map(String) : [];
}

export function branchRequired(branch: JsonValue): string[] {
  return isObject(branch) && Array.isArray(branch.required) ? branch.required.map(String) : [];
}

export function memberForms({ ask, answer_forms }: Question): MemberForms {
  return { ask, answer_forms };
}

export function choiceMembers(question: Question): readonly string[] {
  const branches = question.answer_forms.branch;
  return question.kind !== questionKinds.choice || !Array.isArray(branches) ? [] : branches.flatMap(branchMembers);
}

function conditionsIn(forms: JsonValue | undefined): string[] {
  const set = isObject(forms) ? forms[names.modes.set] : undefined;
  const key = isObject(set) ? set.conditions_in : undefined;
  return typeof key === "string" ? [key] : [];
}

function offers(forms: JsonValue): boolean {
  return isObject(forms) && (Object.hasOwn(forms, refs.element_forms.match) || Object.hasOwn(forms, refs.replies.match_by_list));
}

function shownForms(branch: JsonValue): JsonValue[] {
  const forms = isObject(branch) ? branch[refs.replies.member_forms] : undefined;
  return isObject(forms) ? Object.values(forms).map((entry) => isObject(entry) ? entry.answer_forms : undefined).filter((entry): entry is JsonValue => entry !== undefined) : [];
}

function questionForms(question: Question): JsonValue[] {
  const branches = question.answer_forms.branch;
  return [question.answer_forms, ...Array.isArray(branches) ? branches.flatMap(shownForms) : []];
}

export function setLists(question: Question): string[] {
  return questionForms(question).flatMap(conditionsIn);
}

export function offersMatch(question: Question): boolean {
  return questionForms(question).some(offers);
}

function withoutPointer(forms: JsonObject, shown: ReadonlySet<string>): JsonObject {
  const set = forms[names.modes.set];
  if (!isObject(set) || !conditionsIn(forms).some((key) => shown.has(key))) return forms;
  const { [refs.replies.says]: _pointer, ...kept } = set;
  return { ...forms, [names.modes.set]: kept };
}

function shownBranch(branch: JsonValue, shown: ReadonlySet<string>): JsonValue {
  const forms = isObject(branch) ? branch[refs.replies.member_forms] : undefined;
  if (!isObject(branch) || !isObject(forms)) return branch;
  const entries = Object.entries(forms).map(([member, entry]) => [member, isObject(entry) && isObject(entry.answer_forms) ? { ...entry, answer_forms: withoutPointer(entry.answer_forms, shown) } : entry]);
  return { ...branch, [refs.replies.member_forms]: Object.fromEntries(entries) };
}

export function withShownLists(question: Question, shown: ReadonlySet<string>): Question {
  const branches = question.answer_forms.branch;
  const forms = withoutPointer(question.answer_forms, shown);
  return { ...question, answer_forms: Array.isArray(branches) ? { ...forms, branch: branches.map((branch) => shownBranch(branch, shown)) } : forms };
}
