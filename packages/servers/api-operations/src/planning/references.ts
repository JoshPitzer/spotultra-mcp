import { KEYS, type DefaultPart, type IdentitySource } from "@spotultra/server-core";
import { planningConfig } from "./config.js";
import { bindings } from "./codes.js";
import type { Binding, DefaultedBinding, ElementLookup, FileFill, FileUse, PlanStep, SelectSpec, WrittenContent } from "./types.js";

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

export function defaultWaits(binding: DefaultedBinding): string[] {
  return [...defaultInputs(binding.identity_from, binding.parts), ...(binding.when === undefined ? [] : [binding.when.ref])];
}

type FileBinding = Extract<Binding, { readonly kind: "file" | "files" }>;

export function isWritten(use: FileUse | WrittenContent): use is WrittenContent {
  return "content" in use;
}

function fileUses(binding: FileBinding): readonly FileUse[] {
  return binding.kind === bindings.file ? [binding] : binding.files.filter((use): use is FileUse => !isWritten(use));
}

function fileFills(binding: Binding | undefined): readonly (FileFill & { readonly text: string })[] {
  if (binding?.kind !== bindings.file && binding?.kind !== bindings.files) return [];
  return fileUses(binding).flatMap((use) => Object.entries(use.fill ?? {}).map(([text, fill]) => ({ text, ...fill })));
}

export function handedFields(binding: Binding | undefined): readonly (FileFill & { readonly text?: string })[] {
  return binding?.kind === bindings.hand_over ? [binding] : fileFills(binding);
}

export function fillSteps(binding: Binding): string[] {
  return [...new Set(fileFills(binding).map((fill) => fill.step))];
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

export function choiceRefAt(step: string, at: string): string {
  return ref(step, planningConfig.refs.choice_marker + at);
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

export function pooledRef(key: string, source: Pick<IdentitySource, "operation" | "records">): string {
  return ref(key, planningConfig.refs.lookup_list_marker + sourceKey(source));
}

export function poolSteps(spec: SelectSpec): string[] {
  return [spec.step, ...(spec.pool ?? []).map((entry) => entry.step)];
}

export function servedSpecs(binding: Binding | undefined): readonly (SelectSpec & Partial<Pick<ElementLookup, "at">>)[] {
  if (binding?.kind === bindings.select) return [binding];
  return binding?.kind === bindings.elements ? binding.lookups : [];
}

export function poolFor(binding: Binding | undefined, step: string): string[] {
  return servedSpecs(binding).map(poolSteps).find((keys) => keys.includes(step)) ?? [step];
}

export function pooledSpec(binding: Binding | undefined, step: string): SelectSpec | undefined {
  return servedSpecs(binding).flatMap((spec) => spec.pool ?? []).find((entry) => entry.step === step);
}

export function stepSpec(binding: Binding | undefined, step: string): SelectSpec | undefined {
  if (binding?.kind === bindings.select) return pooledSpec(binding, step) ?? binding;
  return binding?.kind === bindings.elements ? binding.lookups.find((lookup) => lookup.step === step) ?? pooledSpec(binding, step) : undefined;
}

export function tokenBound(binding: Binding | undefined, step: string): boolean {
  return stepSpec(binding, step)?.token !== undefined;
}
