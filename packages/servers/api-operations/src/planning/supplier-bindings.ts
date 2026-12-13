import { KEYS, compareModes, interleave, isChildList, type JsonValue } from "@spotultra/server-core";
import { listLabel } from "./identity-inputs.js";
import { ref, stepSpec } from "./references.js";
import { absenceRules, appliedModes, matchAbsenceRules, bindings, roles, states } from "./codes.js";
import { planningConfig } from "./config.js";
import { filterText } from "./input-facts.js";
import { memberAt } from "./element-answers.js";
import type { Deferred } from "./build-types.js";
import type { Binding, Blocked, PlanInput, SelectSpec, SetCondition } from "./types.js";

const { texts } = planningConfig;

export function resolveSupplierBindings(task: Deferred, inputs: ReadonlyMap<string, PlanInput>, unfiltered: readonly string[] | undefined, matches: ReadonlyMap<string, SelectSpec>): { readonly bound: Map<string, Binding>; readonly blocked: readonly Blocked[] } {
  const blocked: Blocked[] = [];
  const consumerStep = task.consumer;
  const bound = new Map<string, Binding>();
  const served = inputs.get(task.serves ?? task.ref)?.binding;
  const spec = matches.get(task.ref) ?? stepSpec(served, task.ref);
  const stated = (member: string): JsonValue | undefined => spec?.match?.[member] ?? (served?.kind === bindings.set ? served.where.find((condition) => condition.member === member && condition.value !== undefined)?.value : undefined);
  for (const binding of task.source[KEYS.context] ?? []) {
    if (unfiltered?.includes(binding[KEYS.input])) continue;
    const suffix = binding[KEYS.suffix];
    const context = (member: string): Binding => {
      const at = task.at === undefined ? [] : memberAt(member, task.at);
      return { kind: bindings.context, ref: ref(consumerStep, member), ...(at.length ? { at } : {}), ...(suffix === undefined ? {} : { suffix }) };
    };
    const value = binding[KEYS.value];
    const fromMatch = binding[KEYS.from_match];
    const fromCondition = binding[KEYS.from_condition];
    const condition = fromCondition === undefined ? undefined : task.conditions?.[fromCondition];
    if (condition !== undefined) { bound.set(binding[KEYS.input], condition); continue; }
    const matched = fromMatch === undefined ? undefined : stated(fromMatch);
    if (matched !== undefined) { bound.set(binding[KEYS.input], { kind: bindings.value, value: matched }); continue; }
    if (fromMatch !== undefined && binding[KEYS.when_absent] === matchAbsenceRules["search-each"]) {
      const first = binding[KEYS.first_value];
      bound.set(binding[KEYS.input], { kind: bindings.searched, step: ref(task.ref, binding[KEYS.input]), ...(first === undefined ? {} : { first_value: first }) });
      continue;
    }
    const fromMember = binding[KEYS.from_member];
    const from = binding[KEYS.from];
    const fallback = binding[KEYS.fallback];
    if (value !== undefined) { bound.set(binding[KEYS.input], { kind: bindings.value, value }); continue; }
    if (fromMember !== undefined) { bound.set(binding[KEYS.input], { kind: bindings.record_member, member: fromMember }); continue; }
    if (from === undefined) {
      if (binding[KEYS.when_absent] === absenceRules["my-workspace"]) blocked.push({ ref: task.ref, reason: task.kind, detail: interleave(texts.why_my_workspace, [binding[KEYS.input], task.ref, binding[KEYS.input]]) });
      continue;
    }
    const fromRef = ref(consumerStep, from);
    const fromInput = inputs.get(fromRef);
    const absent = fromInput === undefined || fromInput.state === states.left_out || fromInput.state === states.not_chosen;
    if (!absent) { bound.set(binding[KEYS.input], context(from)); continue; }
    switch (binding[KEYS.when_absent]) {
      case absenceRules.fallback:
        if (fallback !== undefined) bound.set(binding[KEYS.input], context(fallback));
        break;
      case absenceRules["my-workspace"]:
        blocked.push({ ref: task.ref, reason: task.kind, detail: interleave(texts.why_my_workspace, [fromRef, task.ref, fromRef]) });
        bound.set(binding[KEYS.input], context(from));
        break;
      case absenceRules["resolve-independently"]:
        break;
      default:
        bound.set(binding[KEYS.input], context(from));
    }
  }
  const filter = isChildList(task.source) ? undefined : task.source[KEYS.match_filter];
  if (filter !== undefined && !isChildList(task.source)) {
    const text = filterText(filter, task.source, spec?.match);
    if (text === undefined) blocked.push({ ref: task.ref, reason: task.kind, detail: interleave(texts.blocked_unfiltered, [listLabel(task.source)]) });
    else bound.set(filter[KEYS.input], { kind: bindings.value, value: text });
  }
  for (const condition of task.role === roles.selection ? setFilters(inputs.get(task.ref)) : []) {
    if (condition.filter === undefined) continue;
    if (condition.resource_step !== undefined) bound.set(condition.filter[KEYS.input], { kind: bindings.context, ref: condition.resource_step });
    else if (condition.value !== undefined) bound.set(condition.filter[KEYS.input], { kind: bindings.value, value: condition.value });
    else continue;
    for (const setting of condition.filter[KEYS.with] ?? []) bound.set(setting[KEYS.input], { kind: bindings.value, value: setting[KEYS.value] });
  }
  return { bound, blocked };
}

function setFilters(input: PlanInput | undefined): readonly SetCondition[] {
  if (input?.binding?.kind !== bindings.set) return [];
  return input.binding.where.filter((condition) => condition.applied === appliedModes.filter && condition.compare !== compareModes.value && condition.tests === undefined && condition.filter !== undefined && (condition.value !== undefined || condition.resource_step !== undefined));
}
