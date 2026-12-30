import { interleave, isObject, type JsonObject, type JsonValue } from "@spotultra/server-core";
import { questionKinds } from "./codes.js";
import { planningConfig } from "./config.js";
import { ref } from "./references.js";
import type { MemberForms, Question, ReturnedField } from "./types.js";

const { answers: names, refs, texts } = planningConfig;

export function branchMembers(branch: JsonValue): string[] {
  const members = isObject(branch) ? branch[refs.replies.members] : undefined;
  return Array.isArray(members) ? members.map(String) : [];
}

export function branchOptional(branch: JsonValue): string[] {
  const optional = isObject(branch) ? branch[refs.replies.optional] : undefined;
  return Array.isArray(optional) ? optional.map(String) : [];
}

export function branchRequired(branch: JsonValue): string[] {
  const optional = branchOptional(branch);
  return branchMembers(branch).filter((member) => !optional.includes(member));
}

export function optionalMembers(members: readonly string[], required: readonly string[]): JsonObject {
  const optional = members.filter((member) => !required.includes(member));
  return optional.length ? { [refs.replies.optional]: optional } : {};
}

export function memberForms({ ask, answer_forms }: Question): MemberForms {
  return { ask, answer_forms };
}

export function returnedForm(offered: readonly ReturnedField[]): JsonObject {
  return { [names.modes.returned]: offered.map(({ step, member }) => ({ [names.returned.step]: step, [names.returned.member]: member })) };
}

export function listedQuestion(question: Question, listed: readonly ReturnedField[]): Question {
  return listed.length === 0 ? question : { ...question, answer_forms: { ...question.answer_forms, ...returnedForm(listed) } };
}

export function returnedQuestion(question: Question, offered: readonly ReturnedField[]): Question {
  const says = interleave(texts.returned_by_several, [offered.map((entry) => entry.step).join(texts.list_separator)]);
  return { ...question, note: question.note === undefined ? says : says + texts.sentence_separator + question.note, answer_forms: { ...question.answer_forms, ...returnedForm(offered) } };
}

export function groupRefs(question: Question): readonly string[] {
  const listed = question.answer_forms[refs.replies.one_of];
  return Array.isArray(listed) ? listed.map(String) : [];
}

export function choiceMembers(question: Question): readonly string[] {
  const branches = question.answer_forms.branch;
  return question.kind !== questionKinds.choice || !Array.isArray(branches) ? [] : branches.flatMap(branchMembers);
}

export function choiceOptional(question: Question): readonly { readonly step: string; readonly member: string }[] {
  const branches = question.answer_forms.branch;
  const at = question.ref.lastIndexOf(ref("", refs.choice_marker));
  if (question.kind !== questionKinds.choice || !Array.isArray(branches) || at < 0) return [];
  const step = question.ref.slice(0, at);
  return branches.flatMap(branchOptional).map((member) => ({ step, member }));
}

function conditionsIn(forms: JsonValue | undefined): string[] {
  const set = isObject(forms) ? forms[names.modes.set] : undefined;
  const key = isObject(set) ? set.conditions_in : undefined;
  return typeof key === "string" ? [key] : [];
}

export function memberFormEntries(branch: JsonValue): [string, JsonObject][] {
  const forms = isObject(branch) ? branch[refs.replies.member_forms] : undefined;
  return isObject(forms) ? Object.entries(forms).flatMap(([member, entry]) => {
    const shown = isObject(entry) ? entry[refs.form_view.answer_forms] : undefined;
    return isObject(shown) ? [[member, shown] as [string, JsonObject]] : [];
  }) : [];
}

function shownForms(branch: JsonValue): JsonValue[] {
  return memberFormEntries(branch).map(([, forms]) => forms);
}

function questionForms(question: Question): JsonValue[] {
  const branches = question.answer_forms.branch;
  return [question.answer_forms, ...Array.isArray(branches) ? branches.flatMap(shownForms) : []];
}

export function setLists(question: Question): string[] {
  return questionForms(question).flatMap(conditionsIn);
}

export function clarifyNote(clarify: JsonValue | undefined): string | undefined {
  return isObject(clarify) ? String(clarify[names.clarify.why]) + texts.sentence_separator + String(clarify[names.clarify.ask_the_person]) : undefined;
}
