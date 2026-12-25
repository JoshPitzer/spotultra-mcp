import { isUnder, sourcesConfig, type JsonValue } from "@spotultra/server-core";
import type { PlanFeedback } from "./build-state.js";
import { bindings, roles } from "./codes.js";
import { held } from "./element-answers.js";
import { ref } from "./references.js";
import { formInvalid } from "./request.js";
import type { Plan, PlanningCorpus, RehearsalEntry } from "./types.js";

const files: readonly string[] = [bindings.file, bindings.files];

function listed(member: string, value: JsonValue): JsonValue {
  return member.split(sourcesConfig.addresses.array_marker).slice(1).reduce<JsonValue>((held) => [held], value);
}

function inputNamed(plan: Plan, step: string, member: string): string {
  return plan.inputs.find((input) => input.step === step && isUnder(member, input.member))?.ref ?? ref(step, member);
}

export async function rehearsePlan(corpus: PlanningCorpus, plan: Plan, feedback: Pick<PlanFeedback, "attempt">): Promise<void> {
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
      if (input.binding.kind === bindings.value) { entries.push({ member: input.member, value: held(input.binding.value, input.absent ?? []) }); continue; }
      const standIn = form.standIn?.(input.member);
      if (standIn === undefined) { complete = false; break; }
      entries.push({ member: input.member, value: listed(input.member, standIn) });
      (files.includes(input.binding.kind) ? placed : substituted).push(input.member);
    }
    if (!complete) continue;
    const refused = await corpus.rehearse(step.operation, entries, substituted, placed);
    if (refused !== undefined) await feedback.attempt(() => formInvalid(refused.member === undefined ? step.key : inputNamed(plan, step.key, refused.member), refused.says));
  }
}
