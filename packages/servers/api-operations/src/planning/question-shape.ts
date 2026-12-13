import { canonicalJson, interleave, isObject, type JsonObject, type JsonValue } from "@spotultra/server-core";
import { questionKinds } from "./codes.js";
import { planningConfig } from "./config.js";
import type { MemberForms, Question } from "./types.js";

const { answers: names, refs, texts } = planningConfig;
const sameAs = names.modes.same_as;

export function branchMembers(branch: JsonValue): string[] {
  return isObject(branch) && Array.isArray(branch.members) ? branch.members.map(String) : [];
}

function branchOptional(branch: JsonValue): string[] {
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

export function namedRecords(questions: readonly Question[], shown: ReadonlySet<string>, looksUp: boolean): JsonObject {
  const forms = questions.flatMap(questionForms);
  const says = looksUp || forms.some(offers);
  const matchAlso = forms.some((entry) => isObject(entry) && Object.hasOwn(entry, refs.replies.match_also));
  const unshown = forms.flatMap(conditionsIn).some((key) => !shown.has(key));
  const notes = {
    ...(says ? { [refs.replies.says]: texts.named_records_says } : {}),
    ...(matchAlso ? { [refs.replies.match_also]: texts.match_also_says } : {}),
    ...(unshown ? { [names.modes.set]: interleave(texts.set_lists_says, [JSON.stringify({ [names.request.lists]: true })]) } : {}),
  };
  return Object.keys(notes).length ? { [refs.replies.named_records]: notes } : {};
}

function withoutSameAs(forms: JsonObject): string {
  const { [sameAs]: _sameAs, ...rest } = forms;
  return canonicalJson(rest);
}

function sharedEntry(forms: JsonObject, shown: readonly (readonly [string, JsonObject])[]): JsonObject | undefined {
  const own = forms[sameAs];
  const found = shown.find(([, other]) => withoutSameAs(other) === withoutSameAs(forms) && (own !== undefined || other[sameAs] === undefined));
  if (found === undefined) return undefined;
  const [key, other] = found;
  const theirs = other[sameAs];
  const differs = own !== undefined && (theirs === undefined || canonicalJson(own) !== canonicalJson(theirs));
  return { [refs.replies.answer_forms_as]: key, ...(differs ? { answer_forms: { [sameAs]: own } } : {}) };
}

export function sharedForms(questions: readonly Question[]): Question[] {
  return questions.map((question) => {
    const branches = question.answer_forms.branch;
    if (!Array.isArray(branches)) return question;
    const shown: [string, JsonObject][] = questions.filter((other) => other !== question).map((other) => [other.ref, other.answer_forms]);
    const entry = (member: string, value: JsonValue): JsonValue => {
      const forms = isObject(value) ? value.answer_forms : undefined;
      if (!isObject(forms)) return value;
      const shared = sharedEntry(forms, shown);
      if (shared === undefined) shown.push([member, forms]);
      return shared ?? value;
    };
    const withShared = (branch: JsonValue): JsonValue => {
      const entries = isObject(branch) ? branch[refs.replies.member_forms] : undefined;
      return isObject(entries) ? { ...branch as JsonObject, [refs.replies.member_forms]: Object.fromEntries(Object.entries(entries).map(([member, value]) => [member, entry(member, value)])) } : branch;
    };
    return { ...question, answer_forms: { ...question.answer_forms, branch: branches.map(withShared) } };
  });
}
