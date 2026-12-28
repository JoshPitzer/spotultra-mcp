import { aloneView, inputReason, inputLabel, takesEachElement } from "./input-forms.js";
import { ref, type StepContext } from "./step-context.js";
import { KEYS, interleave, isObject, memberRefusals, type FixedSource, type JsonObject, type JsonValue, type ValueMember } from "@spotultra/server-core";
import { bindings, states } from "./codes.js";
import { planningConfig } from "./config.js";
import { choiceRefAt } from "./references.js";
import { formInvalid } from "./request.js";
import type { MemberForms, Question } from "./types.js";
import { fittingValues, mapAllowedValue, sameWritten } from "./words.js";
import type { PlanCatalog } from "./build-catalog.js";
import type { PlanForms } from "./build-forms.js";
import { clarifyNote, memberForms } from "./question-shape.js";
import type { PlanAnswers } from "./build-answers.js";
import type { PlanElements } from "./build-elements.js";
import type { PlanInputRegistry, PlanFeedback } from "./build-state.js";
import { leaves, reshaped, baseInput } from "./input-facts.js";
import type { OfferedValues } from "./build-types.js";

const { errors, texts } = planningConfig;
const reasons = errors.reasons;

interface FixedBindingsContext {
  readonly registry: Pick<PlanInputRegistry, "record">;
  readonly catalog: Pick<PlanCatalog, "allowedValues">;
  readonly forms: Pick<PlanForms, "fixedQuestion" | "offeredValues" | "clarify">;
  readonly answers: Pick<PlanAnswers, "answer">;
  readonly elements: Pick<PlanElements, "fillsIn" | "lacks">;
  readonly feedback: Pick<PlanFeedback, "ask">;
  readonly unanswerable: Set<string>;
  readonly fixedOptions: Map<string, { readonly view: JsonObject; readonly instruction?: string }>;
}

export class FixedBindings {
  constructor(private readonly ports: FixedBindingsContext) {}

  async fixed(context: StepContext, member: ValueMember, required: boolean): Promise<void> {
    const source = member[KEYS.source] as FixedSource;
    const key = ref(context.key, member[KEYS.member]);
    const fixedValue = source[KEYS.fixed_value];
    if (fixedValue !== undefined) {
      this.ports.registry.record(baseInput(context, member, required, states.fixed, { binding: { kind: bindings.value, value: fixedValue } }));
      return;
    }
    const answer = this.ports.answers.answer(key);
    const meanings = member[KEYS.meanings];
    const allowed = await this.ports.catalog.allowedValues(source);
    const { refused, shown, instruction, question } = await this.offer(context, member, source);
    const withheld = refused.length > 0 && shown.current.length === 0;
    if (answer !== undefined) {
      if (answer.value === undefined) formInvalid(key, answer.branch === undefined ? reasons.value_required : this.branchRefusal(context, member));
      const given = answer.value;
      const listed = (takesEachElement(member, source) || answer.per_element === true) && Array.isArray(given);
      if (!listed && (Array.isArray(given) || isObject(given))) formInvalid(key, reasons.one_value);
      const items = listed ? leaves(given) : [given];
      const mapped = items.map((item) => mapAllowedValue(item, allowed, meanings));
      const open = items.filter((_, index) => mapped[index] === undefined);
      if (open.length > 0) {
        if (withheld) formInvalid(key, reasons.no_value_accepted);
        const reason = open.some((item) => fittingValues(item, allowed, meanings).length > 1) ? "fits_several" : "fits_none";
        this.ports.registry.record(baseInput(context, member, required, states.unresolved));
        const clarified = this.ports.forms.clarify(inputLabel(context, member[KEYS.member]), open, allowed.filter((value) => !refused.includes(value)), meanings, reason, shown);
        this.ports.feedback.ask({ ...question(), why: inputReason(context), note: clarifyNote(clarified.clarify)!, answer_forms: { ...clarified, ...(takesEachElement(member, source) ? { each_element: true } : {}), ...(instruction === undefined ? {} : { instruction }) } });
        return;
      }
      if (this.ports.elements.lacks(key)) { this.ask(context, member, required, question()); return; }
      const value = listed ? reshaped(given, [...mapped as JsonValue[]]) : mapped[0]!;
      const changed = items.some((item, index) => !sameWritten(mapped[index]!, item));
      this.ports.registry.record(baseInput(context, member, required, states.stated, { binding: { kind: bindings.value, value }, ...(changed ? { mapped_from: given } : {}) }));
      return;
    }
    if (required && shown.current.length === 1 && source[KEYS.applies_to] === undefined) {
      this.ports.registry.record(baseInput(context, member, required, states.fixed, { binding: { kind: bindings.value, value: shown.current[0]! } }));
      return;
    }
    if (!required && (withheld || this.ports.elements.fillsIn(key))) {
      this.ports.registry.record(baseInput(context, member, required, states.left_out));
      this.ports.unanswerable.add(key);
      return;
    }
    if (!required && !this.ports.elements.lacks(key)) {
      this.ports.fixedOptions.set(key, { view: { ...shown.view, ...(takesEachElement(member, source) ? { each_element: true } : {}), ...aloneView(member) }, ...(instruction === undefined ? {} : { instruction }) });
      this.ports.registry.record(baseInput(context, member, required, states.left_out));
      return;
    }
    this.ask(context, member, required, question());
  }

  async answerForms(context: StepContext, member: ValueMember): Promise<MemberForms | undefined> {
    const source = member[KEYS.source] as FixedSource;
    if (source[KEYS.fixed_value] !== undefined) return undefined;
    const { shown, question } = await this.offer(context, member, source);
    return shown.current.length > 1 ? memberForms(question()) : undefined;
  }

  private async offer(context: StepContext, member: ValueMember, source: FixedSource): Promise<{ readonly refused: readonly JsonValue[]; readonly shown: OfferedValues; readonly instruction: string | undefined; readonly question: () => Question }> {
    const refused = memberRefusals(context.loaded.document, member[KEYS.member]).map(({ value }) => value);
    const shown = await this.ports.forms.offeredValues(source, refused);
    const instruction = context.form.instruction(member[KEYS.member]);
    return { refused, shown, instruction, question: () => this.ports.forms.fixedQuestion(context, member, source, shown, instruction) };
  }

  private branchRefusal(context: StepContext, member: ValueMember): string {
    const choices = (context.loaded.document[KEYS.choices] ?? []).filter(({ [KEYS.selected_by]: by }) => typeof by === "object" && by[KEYS.member] === member[KEYS.member]);
    return choices.length ? interleave(reasons.selector_branch, [choices.map((choice) => choiceRefAt(context.key, choice[KEYS.at])).join(texts.list_separator)]) : reasons.value_required;
  }

  private ask(context: StepContext, member: ValueMember, required: boolean, question: Question): void {
    this.ports.registry.record(baseInput(context, member, required, states.unresolved));
    this.ports.feedback.ask(question);
  }
}
