import { sourcesConfig, type JsonValue } from "@spotultra/server-core";
import { bindings, roles } from "./codes.js";
import { ref } from "./references.js";
import { formInvalid } from "./request.js";
import type { Plan, PlanningCorpus, RehearsalEntry } from "./types.js";

const files: readonly string[] = [bindings.file, bindings.files];

function listed(member: string, value: JsonValue): JsonValue {
  return member.split(sourcesConfig.addresses.array_marker).slice(1).reduce<JsonValue>((held) => [held], value);
}

export async function rehearsePlan(corpus: PlanningCorpus, plan: Plan): Promise<void> {
  if (!plan.runnable || corpus.rehearse === undefined) return;
  for (const step of plan.steps) {
    if (step.role !== roles.goal) continue;
    const form = await corpus.form(step.operation);
    const entries: RehearsalEntry[] = [];
    const substituted: string[] = [];
    const placed: string[] = [];
    let complete = true;
    for (const input of plan.inputs) {
      if (input.step !== step.key || input.binding === undefined) continue;
      if (input.binding.kind === bindings.value) { entries.push({ member: input.member, value: input.binding.value }); continue; }
      const standIn = form.standIn?.(input.member);
      if (standIn === undefined) { complete = false; break; }
      entries.push({ member: input.member, value: listed(input.member, standIn) });
      (files.includes(input.binding.kind) ? placed : substituted).push(input.member);
    }
    if (!complete) continue;
    const refused = await corpus.rehearse(step.operation, entries, substituted, placed);
    if (refused !== undefined) formInvalid(refused.member === undefined ? step.key : ref(step.key, refused.member), refused.says);
  }
}
