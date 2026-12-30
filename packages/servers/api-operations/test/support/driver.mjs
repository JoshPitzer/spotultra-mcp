import { operationHandlers } from "../../dist/src/server/operations.js";
import { guid, sample } from "./builders.mjs";
import { optionalEntries, planOf, stepEntries } from "./plan-groups.mjs";
import { expandedForm } from "./form-replies.mjs";

const forms = new Map();

export const sampledSlot = (slot) => sample(slot.descriptor, slot.name);
export const identifiedSlot = (slot) => /Id$/u.test(slot.name) ? guid(5) : sampledSlot(slot);

export function requiredInput(form, valueOf, needed = () => true) {
  const input = {};
  for (const slot of form.slots) if (slot.required && slot.server_owned !== true && needed(slot)) input[slot.key] = valueOf(slot);
  return input;
}

async function formOf(api, id) {
  if (!forms.has(id)) forms.set(id, expandedForm(await operationHandlers.operation_form(api, { id })));
  return forms.get(id);
}

export function descriptorFor(form, member) {
  const [section, path] = [member.slice(0, member.indexOf(":")), member.slice(member.indexOf(":") + 1)];
  const location = { path_parameters: "path", query_parameters: "query", header_parameters: "header", body: "body" }[section];
  const slots = form.slots.filter((slot) => slot.location === location);
  const slot = slots.filter((candidate) => path === candidate.name || path.startsWith(`${candidate.name}.`) || path.startsWith(`${candidate.name}[]`)).sort((left, right) => right.name.length - left.name.length)[0];
  if (slot === undefined) return undefined;
  let descriptor = slot.descriptor;
  let many = false;
  let rest = path.slice(slot.name.length);
  while (rest.length > 0 && descriptor !== undefined) {
    if (rest.startsWith("[]")) { descriptor = descriptor.items; many = true; rest = rest.slice(2); continue; }
    rest = rest.replace(/^\./u, "");
    const found = (descriptor.members ?? []).filter((candidate) => rest === candidate.name || rest.startsWith(`${candidate.name}.`) || rest.startsWith(`${candidate.name}[]`)).sort((left, right) => right.name.length - left.name.length)[0];
    descriptor = found;
    rest = rest.slice(found?.name.length ?? 0);
  }
  if (path.slice(slot.name.length).startsWith("[]")) many = true;
  return descriptor === undefined ? undefined : { descriptor, many };
}

export function listed(form, member) {
  const found = descriptorFor(form, member);
  const levels = member.split("[].").length - 1;
  return found === undefined ? undefined : { ...found, array: found.descriptor.type === "array", nest: (value) => Array.from({ length: levels }).reduce((inner) => [inner], value) };
}

async function answerFor(api, plan, question, setRef, files, answers) {
  const forms_ = question.answer_forms;
  const step = stepEntries(plan).find((candidate) => candidate.step === question.ref.slice(0, question.ref.indexOf("/")));
  const member = question.ref.slice(question.ref.indexOf("/") + 1);
  if (forms_.one_of !== undefined) return undefined;
  if (question.kind === "choice") {
    const prefix = question.ref.slice(0, question.ref.indexOf("/") + 1);
    const branch = forms_.branch.find(({ members = [] }) => members.some((entry) => Object.hasOwn(answers, prefix + entry))) ?? forms_.branch[0];
    const value = branch.name ?? branch.value;
    return { branch: value };
  }
  if (question.kind === "identity" && forms_.id !== undefined) {
    if (question.ref === setRef) return { set: "all" };
    if (forms_.each === true && forms_.set === undefined) return { each: [{ id: guid(1) }] };
    return { id: guid(1) };
  }
  if (forms_.values !== undefined) {
    const found = step === undefined ? undefined : listed(await formOf(api, step.operation), member);
    return { value: found === undefined ? forms_.values[0] : found.nest(found.array ? [forms_.values[0]] : forms_.values[0]) };
  }
  if (forms_.accepts !== undefined) return { value: guid(9) };
  if (forms_.file !== undefined && files) return { file: "sent.txt" };
  if (forms_.value === true || forms_.match !== undefined) {
    const found = step === undefined ? undefined : descriptorFor(await formOf(api, step.operation), member);
    const besideSet = setRef?.includes("[].") === true && question.ref.startsWith(setRef.slice(0, setRef.lastIndexOf("[].") + 3));
    const one = found === undefined ? guid(9) : sample(found.descriptor, member.split(".").at(-1));
    const value = found?.many && !member.includes("[].") && !Array.isArray(one) ? [one] : found?.many && member.includes("[]") && !besideSet ? listed(await formOf(api, step.operation), member).nest(one) : one;
    return { value };
  }
  return undefined;
}

export async function answered(api, operations, { set = true, preset = {}, files = false } = {}) {
  const goal = { operations };
  const answers = { ...preset };
  let plan = await planOf(api, { goal, answers });
  let setRef;
  for (let round = 0; round < 12 && plan.questions.length > 0; round += 1) {
    if (set && setRef === undefined && Object.values(preset).some((answer) => answer.set !== undefined)) setRef = Object.keys(preset).find((key) => preset[key].set !== undefined);
    if (set && setRef === undefined) setRef = [...plan.questions].reverse().find((question) => question.kind === "identity" && question.answer_forms.set !== undefined && question.ref.startsWith(`g${operations.length}/`))?.ref;
    let added = 0;
    for (const asked of plan.questions) {
      const named = asked.answer_forms.one_of?.[0];
      const optional = named === undefined ? undefined : optionalEntries(plan).find((entry) => entry.ref === named || entry.ref.startsWith(`${named}.`));
      const kind = optional === undefined ? undefined : plan.inputs.find((input) => input.ref === optional.ref)?.kind;
      const first = optional?.ref ?? named;
      const question = first === undefined ? asked : { ref: first, kind: kind ?? "person", answer_forms: kind === "identity" ? { id: true, ...(first.includes("[]") ? { each: true } : {}) } : optional?.values !== undefined ? { values: optional.values } : { value: true } };
      if (answers[question.ref] !== undefined) continue;
      const answer = await answerFor(api, plan, question, setRef, files && !question.ref.includes("[]"), answers);
      if (answer === undefined) continue;
      answers[question.ref] = answer;
      added += 1;
    }
    if (added === 0) break;
    try { plan = await planOf(api, { goal, answers }); }
    catch (error) { return { goal, answers, plan, refusal: error, setRef }; }
  }
  return { goal, answers, plan, setRef };
}

export async function planned(api, entry, answer) {
  try {
    const made = await answered(api, [entry.id], { set: false, preset: { [entry.parent]: answer } });
    return made.refusal !== undefined || !made.plan.runnable ? undefined : made;
  } catch { return undefined; }
}
