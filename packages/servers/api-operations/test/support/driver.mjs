import { operationHandlers } from "../../dist/src/server/operations.js";
import { guid, sample } from "./generate.mjs";

const forms = new Map();

async function formOf(api, id) {
  if (!forms.has(id)) forms.set(id, await operationHandlers.operation_form(api, { id }));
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
  for (const segment of path.slice(slot.name.length).split(".").filter(Boolean)) {
    if (segment === "[]") { descriptor = descriptor?.items; many = true; continue; }
    const array = segment.endsWith("[]");
    const name = array ? segment.slice(0, -2) : segment;
    descriptor = descriptor?.members?.find((candidate) => candidate.name === name);
    if (array) { descriptor = descriptor?.items; many = true; }
  }
  if (path.slice(slot.name.length).startsWith("[]")) many = true;
  return descriptor === undefined ? undefined : { descriptor, many };
}

async function answerFor(api, plan, question, setRef) {
  const said = (value) => `use ${typeof value === "string" ? value : JSON.stringify(value)}`;
  const forms_ = question.answer_forms;
  const step = plan.steps.find((candidate) => candidate.step === question.ref.slice(0, question.ref.indexOf("/")));
  const member = question.ref.slice(question.ref.indexOf("/") + 1);
  if (forms_.one_of !== undefined) return undefined;
  if (question.kind === "choice") {
    const branch = forms_.branch[0];
    const value = branch.name ?? branch.value;
    return { from: "person", said: said(value), branch: value };
  }
  if (question.kind === "identity" && forms_.id !== undefined) {
    if (question.ref === setRef) return { from: "person", said: "every one of them", set: "all" };
    if (forms_.each === true && forms_.set === undefined) return { from: "person", said: said(guid(1)), each: [{ id: guid(1) }] };
    return { from: "person", said: said(guid(1)), id: guid(1) };
  }
  if (forms_.values !== undefined) return { from: "person", said: said(forms_.values[0]), value: forms_.each_element ? [forms_.values[0]] : forms_.values[0] };
  if (forms_.value === true || forms_.match !== undefined) {
    const found = step === undefined ? undefined : descriptorFor(await formOf(api, step.operation), member);
    const one = found === undefined ? guid(9) : sample(found.descriptor, member.split(".").at(-1));
    const value = found?.many && !member.includes("[].") && !Array.isArray(one) ? [one] : found?.many && member.includes("[]") ? [one] : one;
    return { from: "person", said: said(value), value };
  }
  return undefined;
}

export async function answered(api, operations, { set = true, preset = {} } = {}) {
  const goal = { operations, need: { said: "generated request" } };
  const answers = { ...preset };
  let plan = await operationHandlers.operation_plan(api, { goal, answers });
  let setRef;
  for (let round = 0; round < 12 && plan.questions.length > 0; round += 1) {
    if (set && setRef === undefined && Object.values(preset).some((answer) => answer.set !== undefined)) setRef = Object.keys(preset).find((key) => preset[key].set !== undefined);
    if (set && setRef === undefined) setRef = [...plan.questions].reverse().find((question) => question.kind === "identity" && question.answer_forms.set !== undefined && question.ref.startsWith(`g${operations.length}/`))?.ref;
    let added = 0;
    for (const asked of plan.questions) {
      const first = asked.answer_forms.one_of?.[0];
      const optional = first === undefined ? undefined : plan.optional?.find((entry) => entry.ref === first);
      const question = first === undefined ? asked : { ref: first, kind: optional?.kind ?? "person", answer_forms: optional?.kind === "identity" ? { id: true, ...(first.includes("[]") ? { each: true } : {}) } : optional?.values !== undefined ? { values: optional.values } : { value: true } };
      if (answers[question.ref] !== undefined) continue;
      const answer = await answerFor(api, plan, question, setRef);
      if (answer === undefined) continue;
      answers[question.ref] = answer;
      added += 1;
    }
    if (added === 0) break;
    try { plan = await operationHandlers.operation_plan(api, { goal, answers }); }
    catch (error) { return { goal, answers, plan, refusal: error, setRef }; }
  }
  return { goal, answers, plan, setRef };
}
