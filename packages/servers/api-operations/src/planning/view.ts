import { KEYS, deprecationView, interleave, requestsConfig, secretInputsNotice, type JsonObject, type JsonValue } from "@spotultra/server-core";
import { bindings, effects, roles, states } from "./codes.js";
import { planningConfig } from "./config.js";
import type { Plan, PlanInput, PlanStep } from "./types.js";
import { conditionForms } from "./catalog.js";
import { choiceMembers, offersMatch, withShownLists } from "./question-shape.js";
import { statedLeaves } from "./element-answers.js";
import { defaultFacts } from "./default-facts.js";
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
    ...(step.held === undefined ? {} : { held: step.held }),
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

function goalKeys(plan: Plan): string[] {
  return plan.steps.filter((step) => step.role === roles.goal).map((step) => step.key);
}

function goalGroups(plan: Plan, entries: readonly { goal: string; entry: JsonObject }[], name: string): JsonObject[] {
  const byGoal = new Map<string, JsonObject[]>();
  for (const { goal, entry } of entries) byGoal.set(goal, [...byGoal.get(goal) ?? [], memberRelative(entry, goal)]);
  const groups = new Map<string, { goals: string[]; entries: JsonObject[] }>();
  for (const goal of goalKeys(plan)) {
    const grouped = byGoal.get(goal);
    if (grouped === undefined) continue;
    const key = JSON.stringify(grouped);
    const group = groups.get(key) ?? { goals: [], entries: grouped };
    group.goals.push(goal);
    groups.set(key, group);
  }
  const every = plan.goal.operations.length;
  return [...groups.values()].map((group) => ({ goals: group.goals.length === every ? planningConfig.refs.all_goals : group.goals, [name]: group.entries }));
}

function goalOf(key: string, goals: ReadonlySet<string>): string | undefined {
  if (goals.has(key)) return key;
  if (!key.includes(planningConfig.refs.separator)) return undefined;
  const { goal } = splitRef(key);
  return goals.has(goal) ? goal : undefined;
}

function stepName(value: string, goal: string): string {
  return value === goal ? planningConfig.refs.goal_step : String(withoutGoal(value, goal));
}

function stepKey(value: string, goal: string, goals: ReadonlySet<string>): string {
  return value === planningConfig.refs.goal_step ? goal : goalOf(value, goals) === undefined ? ref(goal, value) : value;
}

function mapStep(row: JsonObject, rename: (value: string) => string, after: readonly string[]): JsonObject {
  const { after: _after, ...rest } = row;
  return {
    ...rest, step: rename(String(row.step)),
    ...(row.repeat === undefined ? {} : { repeat: rename(String(row.repeat)) }),
    ...(after.length ? { after: [...after] } : {}),
  };
}

function relativeStep(row: JsonObject, goal: string, previous: string | undefined): JsonObject {
  const rename = (value: string): string => stepName(value, goal);
  return mapStep(row, rename, ((row.after ?? []) as string[]).filter((entry) => !(row.role === roles.goal && entry === previous)).map(rename));
}

function absoluteStep(entry: JsonObject, goal: string, previous: string | undefined, goals: ReadonlySet<string>): JsonObject {
  const rename = (value: string): string => stepKey(value, goal, goals);
  const own = ((entry.after ?? []) as string[]).map(rename);
  return mapStep(entry, rename, entry.role === roles.goal && previous !== undefined ? [previous, ...own] : own);
}

function stepsView(plan: Plan, rows: readonly JsonObject[]): JsonObject {
  const order = goalKeys(plan);
  const goals = new Set(order);
  const previousOf = new Map(order.map((goal, index) => [goal, order[index - 1]]));
  const owners = rows.map((row) => goalOf(String(row.step), goals));
  const entries = rows.map((row, index) => ({ goal: owners[index]!, entry: relativeStep(row, owners[index]!, previousOf.get(owners[index]!)) }));
  const rebuilt = order.flatMap((goal) => entries.filter((entry) => entry.goal === goal).map((entry) => absoluteStep(entry.entry, goal, previousOf.get(goal), goals)));
  const exact = owners.every((owner) => owner !== undefined) && JSON.stringify(rebuilt) === JSON.stringify(rows);
  const groups = exact ? goalGroups(plan, entries, planningConfig.refs.grouped.steps) : [];
  return exact && groups.length < order.length ? { steps: groups, steps_grouped: planningConfig.texts.steps_grouped } : { steps: [...rows] };
}

function optionalView(plan: Plan): JsonObject[] {
  const inputs = new Map(plan.inputs.map((input) => [input.ref, input]));
  return goalGroups(plan, plan.optional.map(({ ref: key, ...entry }) => {
    const input = inputs.get(key)!;
    return { goal: input.step, entry: { member: input.member, ...entry } as unknown as JsonObject };
  }), planningConfig.refs.grouped.inputs);
}

function relativeBinding(binding: JsonObject, goal: string): JsonObject {
  const { binding_refs: fields, binding_elements: elements, binding_lookups: lookups, binding_ref_lists: refLists } = planningConfig.refs;
  const own = relativeFields(binding, goal, fields);
  const relative = (key: string, value: JsonValue): JsonValue => !Array.isArray(value) ? value : key === elements || key === lookups ? value.map((element) => relativeFields(element as JsonObject, goal, fields)) : refLists.includes(key) ? value.map((entry) => withoutGoal(entry, goal)) : value;
  return Object.fromEntries(Object.entries(own).map(([key, value]) => [key, relative(key, value)]));
}

function splitRef(key: string): { goal: string; member: string } {
  const { separator } = planningConfig.refs;
  const at = key.indexOf(separator);
  return { goal: key.slice(0, at), member: key.slice(at + separator.length) };
}

function askedInChoice(plan: Plan, input: PlanInput): boolean {
  const prefix = ref(input.step, planningConfig.refs.choice_marker);
  return input.state === states.awaiting_choice && plan.questions.some((question) => question.ref.startsWith(prefix) && choiceMembers(question).includes(input.member));
}

function inputsView(plan: Plan, optional: ReadonlySet<string>): JsonObject[] {
  return goalGroups(plan, plan.inputs.filter((input) => input.binding?.kind !== bindings.same_record && !optional.has(input.ref) && !askedInChoice(plan, input)).map((input) => {
    const { goal, member } = splitRef(input.ref);
    return {
      goal,
      entry: {
        member, kind: input.kind, required: input.required, state: input.state,
        ...(input.deprecated === undefined ? {} : { deprecated: deprecationView(input.deprecated) }),
        ...(input.binding === undefined ? {} : { binding: relativeBinding(input.binding as unknown as JsonObject, goal) }),
      },
    };
  }), planningConfig.refs.grouped.inputs);
}

function writtenListsView(plan: Plan): JsonObject[] {
  return goalGroups(plan, plan.written_lists.map(({ ref: key, ...entry }) => {
    const { goal, member } = splitRef(key);
    return { goal, entry: { member, ...entry } as unknown as JsonObject };
  }), planningConfig.refs.grouped.inputs);
}

function statedValue(input: PlanInput): JsonValue | undefined {
  const binding = input.binding;
  if (binding?.kind === bindings.value) return binding.value;
  return binding?.kind === bindings.elements || binding?.kind === bindings.defaulted ? statedLeaves(binding.value, binding.lookups) : undefined;
}

export function uncheckedView(inputs: readonly PlanInput[]): JsonObject {
  const { replies: names, grouped } = planningConfig.refs;
  const entries = inputs.flatMap((input) => {
    const value = statedValue(input);
    return input.unchecked === undefined || value === undefined ? [] : [{
      [names.ref]: input.ref, [names.value]: value, [names.remedy]: input.unchecked.remedy,
      ...(input.unchecked.lists.length ? { [names.lists]: [...input.unchecked.lists] } : {}),
    }];
  });
  return entries.length ? { [names.unchecked]: { [names.says]: planningConfig.texts.unchecked_says, [grouped.inputs]: entries } } : {};
}

function defaultedView(plan: Plan): JsonObject {
  const { replies: names, grouped } = planningConfig.refs;
  const entries = plan.inputs.flatMap((input) => {
    const binding = input.binding;
    if (binding?.kind !== bindings.defaulted) return [];
    const source = plan.steps.find((step) => binding.lookups.some((lookup) => lookup.step === step.key))?.source;
    const elements = binding.lookups.filter((lookup) => lookup.at.length > 0).map((lookup) => [...lookup.at]);
    return source === undefined ? [] : [{ [names.ref]: input.ref, ...(elements.length ? { [names.elements]: elements } : {}), ...defaultFacts(source, binding.identity_from, binding.parts, binding.separator) }];
  });
  return entries.length ? { [names.defaulted]: { [names.says]: planningConfig.texts.defaulted_says, [grouped.inputs]: entries } } : {};
}

export function planView(plan: Plan): JsonObject {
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
  const shown = new Set(plan.shown_lists);
  return {
    runnable: plan.runnable,
    goal: plan.goal as unknown as JsonValue,
    ...secretInputsNotice(plan.secret_inputs, requestsConfig.secrets.reply.ref),
    ...(plan.sets ? { sets: plan.sets.map((set) => ({ step: set.step, ...setView(set) })), ...(plan.set?.once ? { once: [...plan.set.once] } : {}) } : plan.set ? { set: setView(plan.set) } : {}),
    ...(plan.follow_ups.length ? { follow_ups: plan.follow_ups as unknown as JsonValue } : {}),
    operations: Object.fromEntries(shared),
    ...stepsView(plan, plan.steps.map((step) => stepView(step, stepFacts.get(step.key)!, shared.get(step.operation)!))),
    ...(plan.steps.some((step) => step.if_unlisted !== undefined) ? { if_unlisted: { says: planningConfig.texts.if_unlisted } } : {}),
    ...(plan.steps.some((step) => step.role === roles.lookup) || plan.questions.some(offersMatch) ? { [planningConfig.refs.replies.named_records]: { [planningConfig.refs.replies.says]: planningConfig.texts.named_records_says } } : {}),
    inputs: inputsView(plan, optional),
    ...uncheckedView(plan.inputs),
    ...defaultedView(plan),
    ...copied(plan),
    questions: plan.questions.map((question) => withShownLists(question, shown)) as unknown as JsonValue,
    ...(plan.proposed.length ? { proposed: plan.proposed as unknown as JsonValue } : {}),
    ...(plan.optional.length ? { optional: optionalView(plan) } : {}),
    ...(plan.read_conditions.length ? { read_conditions: plan.read_conditions as unknown as JsonValue } : {}),
    ...(plan.written_lists.length ? { written_lists: { says: interleave(planningConfig.texts.written_lists_says, [planningConfig.answers.answer_forms.written_list]), lists: writtenListsView(plan) } } : {}),
    ...(plan.without_content.length ? { without_content: plan.without_content.map((ref) => ({ ref, says: interleave(planningConfig.texts.without_content_says, [ref]) })) } : {}),
    ...conditionForms(Object.fromEntries(plan.shown_lists.map((key) => [key, plan.lists[key]!])), { ...(plan.expanded === undefined ? {} : { expanded: plan.expanded }) }),
    blocked: plan.blocked as unknown as JsonValue,
  };
}
