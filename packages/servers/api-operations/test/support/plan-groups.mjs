import { planningConfig } from "../../dist/src/planning/config.js";

const { separator, goal_prefix: goalPrefix, binding_refs: bindingRefs, binding_elements: bindingElements, all_goals: allGoals } = planningConfig.refs;
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
const goalRef = new RegExp(`^${escape(goalPrefix)}[0-9]+(${escape(separator)}|$)`, "u");

const refOf = (goal, member) => `${goal}${separator}${member}`;

function goalsOf(plan, group) {
  return group.goals === allGoals ? plan.goal.operations.map((_, index) => `${goalPrefix}${index + 1}`) : group.goals;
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

export function writtenListEntries(plan) {
  return groupEntries(plan, plan.written_lists?.lists);
}

function absoluteBinding(binding, goal) {
  const own = absolute(binding, goal);
  const elements = own[bindingElements];
  return Array.isArray(elements) ? { ...own, [bindingElements]: elements.map((element) => absolute(element, goal)) } : own;
}

export function inputEntries(plan) {
  return groupEntries(plan, plan.inputs).map((entry) => {
    if (entry.binding === undefined) return entry;
    const goal = entry.ref.slice(0, entry.ref.indexOf(separator));
    return { ...entry, binding: absoluteBinding(entry.binding, goal) };
  });
}
