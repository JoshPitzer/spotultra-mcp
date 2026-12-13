import { atIndex, listLabel, memberAt, replyMembers, servedSpecs, within, type DefaultedBinding, type PlanInput, type PlanStep, type SelectSpec } from "../planning/execution-contract.js";
import { KEYS, interleave, shortMember, type IdentitySource, type JsonValue } from "@spotultra/server-core";
import type { RunSelectionState, RunView, RunItemView } from "./state.js";
import { listedIn, planStep, poolMembers } from "./run-facts.js";
import { executionInput } from "./execution-facts.js";
import { Waiting, type RunInputs } from "./execution-inputs.js";
import { joinParts, joinedKinds } from "./joined-parts.js";
import { memberValue, recordName } from "./match.js";
import { RunStop } from "./run-errors.js";
import { runsConfig } from "./config.js";
import type { ListRead, Selection } from "./types.js";

const { codes, texts } = runsConfig;

type Matcher = (records: readonly unknown[], spec: Pick<SelectSpec, "id">) => unknown[];

export class RunDefaultSelection {
  constructor(private readonly run: Pick<RunView, "plan">, private readonly inputs: Pick<RunInputs, "resolveBinding">, private readonly selections: Pick<RunSelectionState, "selectedAt">) {}

  select(step: PlanStep, source: IdentitySource, read: ListRead, input: PlanInput, binding: DefaultedBinding, matching: Matcher, item?: RunItemView): Selection {
    const at = step.at ?? [];
    this.resolvedBy(step, input, binding, at, item);
    const valueOf = (ref: string): unknown => {
      const target = executionInput(this.run, ref);
      return target === undefined ? undefined : atIndex(this.inputs.resolveBinding(target, target.binding, item), memberAt(target.member, at));
    };
    const id = valueOf(binding.identity_from);
    if (id === undefined || id === null) throw new Waiting(step.key);
    const records = matching(read.records, { id: String(id) });
    const record = read.complete && records.length === 1 ? records[0] : undefined;
    const list = listLabel(source);
    const label = this.label(step, input, binding);
    if (record === undefined) throw this.unavailable(step, input, binding, interleave(read.complete ? texts.default_records : texts.default_incomplete, [label, list, JSON.stringify(id), String(records.length)]));
    const joined = joinParts(input.ref, binding.parts, binding.separator, { input: valueOf, field: (part) => memberValue(record, source[KEYS.records], part[KEYS.field]) });
    if (joined.kind === joinedKinds.waiting) throw new Waiting(step.key);
    const name = recordName(record, source);
    if (joined.kind === joinedKinds.lacks) throw this.unavailable(step, input, binding, interleave(texts.default_field, [label, name, list, joined.fields.map((part) => shortMember(source[KEYS.records], part[KEYS.field])).join(texts.list_separator)]));
    return { records: [record], identities: [joined.text], names: [name], read };
  }

  private resolvedBy(step: PlanStep, input: PlanInput, binding: DefaultedBinding, at: readonly number[], item?: RunItemView): void {
    const when = binding.when;
    if (when === undefined) return;
    for (const spec of servedSpecs(executionInput(this.run, when.ref)?.binding)) {
      const placed = spec.at ?? [];
      const first = planStep(this.run, spec.step);
      if (first === undefined || !within(placed, at) && !within(at, placed)) continue;
      const selection = this.selections.selectedAt(spec.step, item);
      if (selection === undefined) throw new Waiting(step.key);
      const list = (selection.list === undefined ? first : listedIn(poolMembers(this.run, first), selection) ?? first).operation;
      if (list !== when.resolved_by) throw this.unavailable(step, input, binding, interleave(texts.default_other_list, [this.label(step, input, binding), when.ref, list, when.resolved_by]));
    }
  }

  private served(step: PlanStep, binding: DefaultedBinding): JsonValue[] {
    return binding.lookups.filter((lookup) => lookup.step === step.key && lookup.at.length > 0).map((lookup) => [...lookup.at]);
  }

  private label(step: PlanStep, input: PlanInput, binding: DefaultedBinding): string {
    const served = this.served(step, binding);
    return served.length ? input.ref + interleave(texts.default_elements, [JSON.stringify(served)]) : input.ref;
  }

  private unavailable(step: PlanStep, input: PlanInput, binding: DefaultedBinding, detail: string): RunStop {
    const question = input.fallback;
    const kept = binding.lookups.filter((lookup) => lookup.step !== step.key).map((lookup) => [...lookup.at]);
    const forms = kept.length ? { [replyMembers.default]: { [replyMembers.says]: texts.default_kept_says, [replyMembers.elements]: kept } } : {};
    return new RunStop(codes.stop_reasons.default_unavailable, detail, question === undefined ? undefined : { ...question, ask: detail + question.ask, answer_forms: { ...question.answer_forms, ...forms } });
  }
}
