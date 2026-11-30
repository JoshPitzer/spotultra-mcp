import { KEYS, interleave, requestsConfig, secretInputsNotice, type JsonObject, type JsonValue } from "@spotultra/server-core";
import { bindings, effects, roles } from "./codes.js";
import { planningConfig } from "./config.js";
import type { Plan, PlanStep } from "./types.js";
import { repeatsPerRecord } from "./repeats.js";

function stepView(step: PlanStep): JsonObject {
  return {
    step: step.key, operation: step.operation, name: step.name, effect: step.effect, role: step.role,
    ...(step.serves === undefined ? {} : { serves: step.serves }),
    ...(step.source === undefined ? {} : { list: step.source[KEYS.collection], scope: step.source[KEYS.scope], paging: step.source[KEYS.paging][KEYS.by] }),
    ...(step.repeat === undefined ? {} : { repeat: step.repeat }),
    ...(step.in_kind === undefined ? {} : { in_kind: step.in_kind as unknown as JsonValue }),
    ...(step.if_unlisted === undefined ? {} : { if_unlisted: { reads: step.if_unlisted.map((probe) => ({ operation: probe.operation, name: probe.name, kind: probe.kind, input: probe.input })), says: planningConfig.texts.if_unlisted } }),
    ...(step.after.length ? { after: [...step.after] } : {}),
  };
}

export function conditionForms(lists: Readonly<Record<string, JsonObject>>): JsonObject {
  if (!Object.keys(lists).length) return {};
  const names: Readonly<Record<string, string>> = planningConfig.refs.condition_forms;
  const says: Readonly<Record<string, string>> = { [names.expressions!]: planningConfig.where.expressions_says, [names.absent!]: planningConfig.texts.absent_says, [names.several_values!]: planningConfig.texts.several_values_says, [names.fragment!]: planningConfig.texts.fragment_says, [names.bounds!]: planningConfig.texts.bounds_says, [names.child_list!]: planningConfig.texts.child_list_says };
  const used = new Set(Object.values(lists).flatMap((list) => Array.isArray(list.forms) ? list.forms as string[] : []));
  const forms = Object.fromEntries(Object.entries(says).filter(([name]) => used.has(name)));
  return { lists: lists as unknown as JsonValue, ...(Object.keys(forms).length ? { condition_forms: forms } : {}) };
}

function copied(plan: Plan): JsonObject {
  const groups = new Map<string, string[]>();
  for (const input of plan.inputs) {
    if (input.binding?.kind !== bindings.same_record) continue;
    groups.set(input.binding.anchor, [...groups.get(input.binding.anchor) ?? [], input.ref]);
  }
  return groups.size ? { copied_from_record: { says: planningConfig.texts.copied_from_record, groups: [...groups].map(([record_of, inputs]) => ({ record_of, inputs })) } } : {};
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
  return {
    plan_sha256: plan.plan_sha256,
    runnable: plan.runnable,
    goal: plan.goal as unknown as JsonValue,
    ...secretInputsNotice(plan.secret_inputs, requestsConfig.secrets.reply.ref),
    ...(plan.sets ? { sets: plan.sets.map((set) => ({ step: set.step, ...setView(set) })), ...(plan.set?.once ? { once: [...plan.set.once] } : {}) } : plan.set ? { set: setView(plan.set) } : {}),
    ...(plan.follow_ups.length ? { follow_ups: plan.follow_ups as unknown as JsonValue } : {}),
    steps: plan.steps.map(stepView),
    inputs: plan.inputs.filter((input) => input.binding?.kind !== bindings.same_record && !optional.has(input.ref)).map((input) => ({
      ref: input.ref, kind: input.kind, required: input.required, state: input.state,
      ...(input.binding === undefined ? {} : { binding: input.binding as unknown as JsonValue }),
      ...(input.from === undefined ? {} : { from: input.from }),
      ...(input.said === undefined ? {} : { said: input.said }),
    })),
    ...copied(plan),
    questions: plan.questions as unknown as JsonValue,
    ...(plan.proposed.length ? { proposed: plan.proposed as unknown as JsonValue } : {}),
    ...(plan.optional.length ? { optional: plan.optional as unknown as JsonValue } : {}),
    ...(plan.read_conditions.length ? { read_conditions: plan.read_conditions as unknown as JsonValue } : {}),
    ...(plan.written_lists.length ? { written_lists: { says: planningConfig.texts.written_lists_says, lists: plan.written_lists as unknown as JsonValue } } : {}),
    ...(plan.without_content.length ? { without_content: plan.without_content.map((ref) => ({ ref, says: interleave(planningConfig.texts.without_content_says, [ref]) })) } : {}),
    ...conditionForms(plan.lists),
    blocked: plan.blocked as unknown as JsonValue,
  };
}
