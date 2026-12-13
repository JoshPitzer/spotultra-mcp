import type { RunView } from "./state.js";
import { KEYS, shortMember, type JsonObject } from "@spotultra/server-core";
import { bindings, stepSpec, type Binding, type PlanStep } from "../planning/execution-contract.js";
import { evidenceMembers, fallbackEvidence } from "./condition-evidence.js";
import { shownRecords } from "./match.js";
import { inputOf } from "./run-facts.js";
import type { Selection } from "./types.js";

function matchedMembers(binding: Binding | undefined, step: PlanStep): readonly string[] | undefined {
  const own = stepSpec(binding, step.key);
  if (own !== undefined) return Object.keys(own.match ?? {});
  return binding?.kind === bindings.each ? [...new Set(binding.elements.flatMap((element) => Object.keys(element.match ?? {})))] : undefined;
}

function servedBinding(run: Pick<RunView, "plan">, step: PlanStep): Binding | undefined {
  return inputOf(run, step.serves ?? step.key)?.binding;
}

export function usedMembers(run: Pick<RunView, "plan">, step: PlanStep): readonly string[] {
  const binding = servedBinding(run, step);
  return matchedMembers(binding, step) ?? (binding?.kind === bindings.set ? evidenceMembers(binding.where) : []);
}

export function targetsOf(run: Pick<RunView, "matched" | "plan">, step: PlanStep | undefined, selection: Selection | undefined): Map<unknown, JsonObject> {
  const targets = new Map<unknown, JsonObject>();
  const source = step?.source;
  if (step === undefined || source === undefined || selection === undefined) return targets;
  const shown = shownRecords(step.list, source, selection.records, selection.names, usedMembers(run, step));
  const stated = new Set((matchedMembers(servedBinding(run, step), step) ?? []).map((member) => shortMember(source[KEYS.records], member)));
  selection.records.forEach((record, index) => {
    const name = selection.names[index] ?? "";
    const { naming } = shown[index]!;
    const show = Object.fromEntries(Object.entries(shown[index]!.show).filter(([member]) => !stated.has(member)));
    const binding = run.plan.inputs.find((input) => input.binding?.kind === bindings.set && input.binding.step === step.key)?.binding;
    const fallback = fallbackEvidence(record, source[KEYS.records], binding?.kind === bindings.set ? binding.where : []);
    targets.set(record, {
      name, id: selection.identities[index] ?? null,
      ...(fallback.length ? { coalesce: fallback } : {}),
      ...(Object.keys(show).length ? { show } : {}),
      ...(naming.unnamed ? { no_name: true, named_by: shortMember(source[KEYS.records], naming.member) } : {}),
      ...(record !== null && typeof record === "object" && run.matched.has(record) ? { matched_in: run.matched.get(record)!.map((entry) => ({ ...entry, records: [...entry.records] })) } : {}),
    });
  });
  return targets;
}
