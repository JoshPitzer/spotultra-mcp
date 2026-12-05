import { KEYS, interleave, requestsConfig, secretInputsNotice, type JsonObject, type JsonValue } from "@spotultra/server-core";
import { bindings, effects, roles } from "./codes.js";
import { planningConfig } from "./config.js";
import type { Plan, PlanRequest, PlanStep } from "./types.js";
import { conditionForms } from "./catalog.js";
import { repeatsPerRecord } from "./repeats.js";
import { ref } from "./step-context.js";

function operationFacts(step: PlanStep): JsonObject {
  return {
    name: step.name, effect: step.effect,
    ...(step.source === undefined ? {} : { list: step.source[KEYS.collection], scope: step.source[KEYS.scope], paging: step.source[KEYS.paging][KEYS.by] }),
  };
}

function sharedFacts(plan: Plan, stepFacts: ReadonlyMap<string, JsonObject>): Map<string, JsonObject> {
  const shared = new Map<string, JsonObject>();
  for (const step of plan.steps) {
    const facts = stepFacts.get(step.key)!;
    const known = shared.get(step.operation);
    shared.set(step.operation, known === undefined ? facts : Object.fromEntries(Object.entries(known).filter(([key, value]) => JSON.stringify(facts[key]) === JSON.stringify(value))));
  }
  return shared;
}

function stepView(step: PlanStep, facts: JsonObject, shared: JsonObject): JsonObject {
  return {
    step: step.key, operation: step.operation,
    ...Object.fromEntries(Object.entries(facts).filter(([key]) => !Object.hasOwn(shared, key))),
    role: step.role,
    ...(step.repeat === undefined ? {} : { repeat: step.repeat }),
    ...(step.in_kind === undefined ? {} : { in_kind: step.in_kind as unknown as JsonValue }),
    ...(step.own?.where.length ? { where: step.own.where as unknown as JsonValue } : {}),
    ...(step.if_unlisted === undefined ? {} : { if_unlisted: { reads: step.if_unlisted.map((probe) => ({ operation: probe.operation, name: probe.name, kind: probe.kind, input: probe.input })) } }),
    ...(step.after.length ? { after: [...step.after] } : {}),
  };
}

function copied(plan: Plan): JsonObject {
  const groups = new Map<string, string[]>();
  for (const input of plan.inputs) {
    if (input.binding?.kind !== bindings.same_record) continue;
    groups.set(input.binding.anchor, [...groups.get(input.binding.anchor) ?? [], input.ref]);
  }
  return groups.size ? { copied_from_record: { says: planningConfig.texts.copied_from_record, groups: [...groups].map(([record_of, inputs]) => ({ record_of, inputs })) } } : {};
}

function withoutGoal(value: JsonValue, goal: string): JsonValue {
  const prefix = ref(goal, "");
  return typeof value === "string" && value.startsWith(prefix) ? value.slice(prefix.length) : value;
}

function relativeFields(entry: JsonObject, goal: string, fields: readonly string[]): JsonObject {
  return Object.fromEntries(Object.entries(entry).map(([key, value]) => [key, fields.includes(key) ? withoutGoal(value, goal) : value]));
}

function memberRelative(entry: JsonObject, goal: string): JsonObject {
  const { reply } = requestsConfig.secrets;
  const notice = entry[reply.secret_inputs] as JsonObject | undefined;
  if (notice === undefined) return entry;
  const members = (notice[reply.members] as JsonObject[]).map((member) => relativeFields(member, goal, [reply.ref]));
  return { ...entry, [reply.secret_inputs]: { ...notice, [reply.members]: members } };
}

function goalGroups(plan: Plan, entries: readonly { goal: string; entry: JsonObject }[]): JsonObject[] {
  const byGoal = new Map<string, JsonObject[]>();
  for (const { goal, entry } of entries) byGoal.set(goal, [...byGoal.get(goal) ?? [], memberRelative(entry, goal)]);
  const groups = new Map<string, { goals: string[]; inputs: JsonObject[] }>();
  for (const step of plan.steps) {
    const grouped = byGoal.get(step.key);
    if (grouped === undefined) continue;
    const key = JSON.stringify(grouped);
    const group = groups.get(key) ?? { goals: [], inputs: grouped };
    group.goals.push(step.key);
    groups.set(key, group);
  }
  const every = plan.goal.operations.length;
  return [...groups.values()].map((group) => group.goals.length === every ? { ...group, goals: planningConfig.refs.all_goals } : group);
}

function optionalView(plan: Plan): JsonObject[] {
  const inputs = new Map(plan.inputs.map((input) => [input.ref, input]));
  return goalGroups(plan, plan.optional.map(({ ref: key, ...entry }) => {
    const input = inputs.get(key)!;
    return { goal: input.step, entry: { member: input.member, ...entry } as unknown as JsonObject };
  }));
}

function relativeBinding(binding: JsonObject, goal: string): JsonObject {
  const { binding_refs: fields, binding_elements: elements } = planningConfig.refs;
  const own = relativeFields(binding, goal, fields);
  const list = own[elements];
  return Array.isArray(list) ? { ...own, [elements]: list.map((element) => relativeFields(element as JsonObject, goal, fields)) } : own;
}

function splitRef(key: string): { goal: string; member: string } {
  const { separator } = planningConfig.refs;
  const at = key.indexOf(separator);
  return { goal: key.slice(0, at), member: key.slice(at + separator.length) };
}

function inputsView(plan: Plan, optional: ReadonlySet<string>): JsonObject[] {
  return goalGroups(plan, plan.inputs.filter((input) => input.binding?.kind !== bindings.same_record && !optional.has(input.ref)).map((input) => {
    const { goal, member } = splitRef(input.ref);
    return {
      goal,
      entry: {
        member, kind: input.kind, required: input.required, state: input.state,
        ...(input.binding === undefined ? {} : { binding: relativeBinding(input.binding as unknown as JsonObject, goal) }),
      },
    };
  }));
}

function writtenListsView(plan: Plan): JsonObject[] {
  return goalGroups(plan, plan.written_lists.map(({ ref: key, ...entry }) => {
    const { goal, member } = splitRef(key);
    return { goal, entry: { member, ...entry } as unknown as JsonObject };
  }));
}

export function planView(plan: Plan, request?: Pick<PlanRequest, "condition_forms_seen">): JsonObject {
  const setView = (set: NonNullable<Plan["set"]>): JsonObject => {
    const writes = plan.steps.some((step) => step.role === roles.goal && step.effect === effects.write
      && !plan.set?.once?.includes(step.key) && (!plan.sets || step.repeat === set.ref));
    return {
      ref: set.ref, ...(set.fills ? { fills_list: true } : { repeats_goal: true }),
      ...(set.after ? { after: [...set.after] } : {}),
      ...(set.collections ? { collections: [...set.collections] } : {}),
      ...(set.source_ref ? { source_ref: set.source_ref } : {}),
      ...(set.relations ? { relationships: set.relations.map((relation) => ({ parent: relation.parent, child: relation.child, ...(relation.ancestors ? { ancestors: [...relation.ancestors] } : {}), ...(relation.pairs ? { pairs: relation.pairs.map((pair) => ({ ...pair })) } : { all_combinations: true }) })) } : {}),
      ...(set.outer ? { read_for_each_record_of: set.outer } : {}),
      ...(set.ancestors ? { ancestors: [...set.ancestors] } : {}),
      ...(repeatsPerRecord(plan) ? { outside_the_call: planningConfig.texts.set_outside_the_call } : {}),
      ...(set.once ? { once: [...set.once] } : {}),
      ...(plan.runnable && writes ? { on_failure: planningConfig.texts.set_carry_on } : {}),
    };
  };
  const optional = new Set(plan.optional.map((entry) => entry.ref));
  const stepFacts = new Map(plan.steps.map((step) => [step.key, operationFacts(step)]));
  const shared = sharedFacts(plan, stepFacts);
  return {
    plan_sha256: plan.plan_sha256,
    runnable: plan.runnable,
    goal: plan.goal as unknown as JsonValue,
    ...secretInputsNotice(plan.secret_inputs, requestsConfig.secrets.reply.ref),
    ...(plan.sets ? { sets: plan.sets.map((set) => ({ step: set.step, ...setView(set) })), ...(plan.set?.once ? { once: [...plan.set.once] } : {}) } : plan.set ? { set: setView(plan.set) } : {}),
    ...(plan.follow_ups.length ? { follow_ups: plan.follow_ups as unknown as JsonValue } : {}),
    operations: Object.fromEntries(shared),
    steps: plan.steps.map((step) => stepView(step, stepFacts.get(step.key)!, shared.get(step.operation)!)),
    ...(plan.steps.some((step) => step.if_unlisted !== undefined) ? { if_unlisted: { says: planningConfig.texts.if_unlisted } } : {}),
    inputs: inputsView(plan, optional),
    ...copied(plan),
    questions: plan.questions as unknown as JsonValue,
    ...(plan.proposed.length ? { proposed: plan.proposed as unknown as JsonValue } : {}),
    ...(plan.optional.length ? { optional: optionalView(plan) } : {}),
    ...(plan.read_conditions.length ? { read_conditions: plan.read_conditions as unknown as JsonValue } : {}),
    ...(plan.written_lists.length ? { written_lists: { says: planningConfig.texts.written_lists_says, lists: writtenListsView(plan) } } : {}),
    ...(plan.without_content.length ? { without_content: plan.without_content.map((ref) => ({ ref, says: interleave(planningConfig.texts.without_content_says, [ref]) })) } : {}),
    ...conditionForms(plan.lists, { ...(plan.expanded === undefined ? {} : { expanded: plan.expanded }), ...(request?.condition_forms_seen === undefined ? {} : { condition_forms_seen: request.condition_forms_seen }) }),
    blocked: plan.blocked as unknown as JsonValue,
  };
}
