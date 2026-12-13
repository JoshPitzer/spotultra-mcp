import { KEYS, type DefaultPart, type IdentitySource } from "@spotultra/server-core";
import { planningConfig } from "./config.js";
import { bindings } from "./codes.js";
import type { Binding, PlanStep, SelectSpec } from "./types.js";

export function ref(...parts: string[]): string {
  return parts.join(planningConfig.refs.separator);
}

export function partRefs<T extends DefaultPart>(owner: string, parts: readonly T[]): T[] {
  return parts.map((part) => typeof part === "string" ? ref(owner, part) as T : part);
}

export function inputParts(parts: readonly DefaultPart[]): string[] {
  return parts.filter((part): part is string => typeof part === "string");
}

export function defaultInputs(identityFrom: string, parts: readonly DefaultPart[]): string[] {
  return [identityFrom, ...inputParts(parts)];
}

export function inputReference(owner: string, member: string): string {
  return ref(owner, member);
}

export function itemReference(step: string, item: number): string {
  return ref(step, String(item));
}

export function ownListRef(step: string): string {
  return ref(step, planningConfig.refs.own_list);
}

export function elementStep(key: string, at: readonly number[]): string {
  return ref(key, planningConfig.refs.element_marker + at.join(planningConfig.refs.element_path_joiner));
}

export function lookupListRef(key: string): string {
  return ref(key, planningConfig.refs.lookup_list_marker);
}

export function sourceKey(source: Pick<IdentitySource, "operation" | "records">): string {
  return source[KEYS.operation] + planningConfig.refs.source_key_separator + source[KEYS.records];
}

export function questionRef(step: Pick<PlanStep, "key" | "serves" | "at">): string {
  return step.at === undefined ? step.serves ?? step.key : step.key;
}

export function stepSpec(binding: Binding | undefined, step: string): SelectSpec | undefined {
  if (binding?.kind === bindings.select) return binding;
  return binding?.kind === bindings.elements ? binding.lookups.find((lookup) => lookup.step === step) : undefined;
}
