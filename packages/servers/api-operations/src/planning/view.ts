import type { JsonObject, JsonValue } from "../shared/json.js";
import { planningConfig } from "./config.js";
import type { Plan, PlanStep } from "./types.js";

function stepView(step: PlanStep): JsonObject {
  return {
    step: step.key, operation: step.operation, name: step.name, effect: step.effect, role: step.role,
    ...(step.serves === undefined ? {} : { serves: step.serves }),
    ...(step.source === undefined ? {} : { list: step.source.collection, scope: step.source.scope, paging: step.source.paging.by }),
    ...(step.repeat === undefined ? {} : { repeat: step.repeat }),
    ...(step.in_kind === undefined ? {} : { in_kind: step.in_kind as unknown as JsonValue }),
    ...(step.if_unlisted === undefined ? {} : { if_unlisted: { reads: step.if_unlisted.map((probe) => ({ operation: probe.operation, name: probe.name, kind: probe.kind, input: probe.input })), says: planningConfig.texts.if_unlisted } }),
    ...(step.after.length ? { after: [...step.after] } : {}),
  };
}

export function planView(plan: Plan): JsonObject {
  return {
    plan_sha256: plan.plan_sha256,
    runnable: plan.runnable,
    goal: plan.goal as unknown as JsonValue,
    ...(plan.set === undefined ? {} : { set: { ref: plan.set.ref, ...(plan.set.fills ? { fills_list: true } : { repeats_goal: true }), ...(plan.set.outer === undefined ? {} : { read_for_each_record_of: plan.set.outer }), ...(plan.set.once === undefined ? {} : { once: [...plan.set.once] }), ...(plan.runnable && plan.steps.some((step) => step.role === "goal" && step.effect === "write" && plan.set?.once?.includes(step.key) !== true) ? { on_failure: planningConfig.texts.set_carry_on } : {}) } }),
    ...(plan.follow_ups.length ? { follow_ups: plan.follow_ups as unknown as JsonValue } : {}),
    steps: plan.steps.map(stepView),
    inputs: plan.inputs.map((input) => ({
      ref: input.ref, kind: input.kind, required: input.required, state: input.state,
      ...(input.binding === undefined ? {} : { binding: input.binding as unknown as JsonValue }),
      ...(input.from === undefined ? {} : { from: input.from }),
      ...(input.said === undefined ? {} : { said: input.said }),
    })),
    questions: plan.questions as unknown as JsonValue,
    ...(plan.proposed.length ? { proposed: plan.proposed as unknown as JsonValue } : {}),
    ...(plan.optional.length ? { optional: plan.optional as unknown as JsonValue } : {}),
    ...(Object.keys(plan.lists).length ? { lists: plan.lists as unknown as JsonValue } : {}),
    blocked: plan.blocked as unknown as JsonValue,
  };
}
