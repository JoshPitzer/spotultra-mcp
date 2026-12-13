import { isObject, type JsonValue } from "@spotultra/server-core";
import { questionKinds } from "./codes.js";
import type { Question } from "./types.js";

export function branchMembers(branch: JsonValue): string[] {
  return isObject(branch) && Array.isArray(branch.members) ? branch.members.map(String) : [];
}

export function choiceMembers(question: Question): readonly string[] {
  const branches = question.answer_forms.branch;
  return question.kind !== questionKinds.choice || !Array.isArray(branches) ? [] : branches.flatMap(branchMembers);
}
