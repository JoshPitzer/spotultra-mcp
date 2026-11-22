import { interleave, type Choice, type ChoiceScopeRule } from "@spotultra/server-core";
import { planningConfig } from "./config.js";
import type { DeclaredScope, PlanningForm } from "./types.js";

const disagrees = planningConfig.errors.scope_disagrees;

function stated(scope: ChoiceScopeRule | DeclaredScope | undefined): string {
  return scope === undefined ? disagrees.none : interleave(disagrees.scope, [scope.member, scope.values.map(String).join(planningConfig.texts.list_separator)]);
}

function agrees(published: ChoiceScopeRule | undefined, declared: DeclaredScope | undefined): boolean {
  if (published === undefined || declared === undefined) return published === declared;
  return published.member === declared.member && published.values.length === declared.values.length && published.values.every((value) => declared.values.includes(value));
}

export function scopeDisagreement(choices: readonly Choice[], form: PlanningForm): string | undefined {
  for (const choice of choices) {
    const declared = typeof choice.selected_by === "object" ? form.declaredScope?.(choice.selected_by.member) : undefined;
    if (!agrees(choice.scope, declared)) return interleave(disagrees.parts, [choice.at, stated(choice.scope), stated(declared)]);
  }
  return undefined;
}
