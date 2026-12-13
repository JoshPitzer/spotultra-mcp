import { planningConfig } from "../../dist/src/planning/config.js";
import { roles } from "../../dist/src/planning/codes.js";

const { separator, goal_prefix: goalPrefix, binding_refs: bindingRefs, binding_elements: bindingElements, binding_lookups: bindingLookups, all_goals: allGoals, goal_step: goalStep } = planningConfig.refs;
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
const goalRef = new RegExp(`^${escape(goalPrefix)}[0-9]+(${escape(separator)}|$)`, "u");

const refOf = (goal, member) => `${goal}${separator}${member}`;

function goalsOf(plan, group) {
  return group.goals === allGoals ? goalKeys(plan) : group.goals;
}

function groupEntries(plan, groups = []) {
  return groups.flatMap((group) => goalsOf(plan, group).flatMap((goal) => group.inputs.map(({ member, ...entry }) => ({ ref: refOf(goal, member), ...entry }))));
}

function absolute(entry, goal) {
  return Object.fromEntries(Object.entries(entry).map(([key, value]) => [key, bindingRefs.includes(key) && typeof value === "string" && !goalRef.test(value) ? refOf(goal, value) : value]));
}

export function optionalEntries(plan) {
  return groupEntries(plan, plan.optional);
}

export function inputOf(plan, ref) {
  return plan.inputs.find((entry) => entry.ref === ref);
}

export function writtenListEntries(plan) {
  return groupEntries(plan, plan.written_lists?.lists);
}

function absoluteBinding(binding, goal) {
  const own = absolute(binding, goal);
  return Object.fromEntries(Object.entries(own).map(([key, value]) => [key, (key === bindingElements || key === bindingLookups) && Array.isArray(value) ? value.map((element) => absolute(element, goal)) : value]));
}

function goalKeys(plan) {
  return plan.goal.operations.map((_, index) => `${goalPrefix}${index + 1}`);
}

function stepKey(value, goal) {
  return value === goalStep ? goal : goalRef.test(value) ? value : refOf(goal, value);
}

export function stepEntries(plan) {
  if (plan.steps[0]?.goals === undefined) return plan.steps;
  const order = goalKeys(plan);
  return order.flatMap((goal, index) => {
    const group = plan.steps.find((candidate) => candidate.goals === allGoals || candidate.goals.includes(goal));
    return (group?.steps ?? []).map(({ after = [], ...entry }) => {
      const own = after.map((value) => stepKey(value, goal));
      const all = entry.role === roles.goal && index > 0 ? [order[index - 1], ...own] : own;
      return { ...entry, step: stepKey(entry.step, goal), ...(entry.repeat === undefined ? {} : { repeat: stepKey(entry.repeat, goal) }), ...(all.length ? { after: all } : {}) };
    });
  });
}

export function inputEntries(plan) {
  return groupEntries(plan, plan.inputs).map((entry) => {
    if (entry.binding === undefined) return entry;
    const goal = entry.ref.slice(0, entry.ref.indexOf(separator));
    return { ...entry, binding: absoluteBinding(entry.binding, goal) };
  });
}

export function memberFormsOf(plan, choice, member) {
  const { member_forms: memberForms, answer_forms_as: formsAs } = planningConfig.refs.replies;
  const earlier = choice.answer_forms.branch.flatMap((branch) => Object.entries(branch[memberForms] ?? {}));
  const entryOf = (key) => earlier.find(([name]) => name === key)?.[1];
  const resolve = (entry) => {
    const named = entry[formsAs];
    if (named === undefined) return entry;
    const question = plan.questions.find((candidate) => candidate.ref === named);
    const shared = question === undefined ? resolve(entryOf(named)).answer_forms : question.answer_forms;
    return { answer_forms: { ...shared, ...entry.answer_forms } };
  };
  return resolve(entryOf(member));
}
