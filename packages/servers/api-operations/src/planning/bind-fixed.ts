import { aloneView, inputReason, inputLabel, takesEachElement } from "./input-forms.js";
import { ref, type StepContext } from "./step-context.js";
import { KEYS, isObject, memberRefusals, type FixedSource, type JsonObject, type JsonValue, type ValueMember } from "@spotultra/server-core";
import { bindings, states } from "./codes.js";
import { planningConfig } from "./config.js";
import { formInvalid } from "./request.js";
import type { Question } from "./types.js";
import { fittingValues, mapAllowedValue, sameWritten, type ValueNames } from "./words.js";
import type { PlanCatalog } from "./build-catalog.js";
import type { PlanForms } from "./build-forms.js";
import { clarifyNote } from "./question-shape.js";
import type { PlanAnswers } from "./build-answers.js";
import type { PlanElements } from "./build-elements.js";
import type { PlanInputRegistry, PlanFeedback } from "./build-state.js";
import { leaves, reshaped, baseInput } from "./input-facts.js";

const { errors } = planningConfig;
const reasons = errors.reasons;
const answered = { answered: true } as const;

interface FixedBindingsContext {
  readonly registry: Pick<PlanInputRegistry, "record">;
  readonly catalog: Pick<PlanCatalog, "allowedValues">;
  readonly forms: Pick<PlanForms, "fixedQuestion" | "offeredValues" | "clarify">;
  readonly answers: Pick<PlanAnswers, "answer">;
  readonly elements: Pick<PlanElements, "fillsIn" | "lacks">;
  readonly feedback: Pick<PlanFeedback, "ask">;
  readonly unanswerable: Set<string>;
  readonly fixedOptions: Map<string, { readonly view: JsonObject; readonly meanings?: ValueNames; readonly instruction?: string }>;
}

export class FixedBindings {
  constructor(private readonly ports: FixedBindingsContext) {}

  async fixed(context: StepContext, member: ValueMember, required: boolean): Promise<void> {
    const source = member[KEYS.source] as FixedSource;
    const key = ref(context.key, member[KEYS.member]);
    const answer = this.ports.answers.answer(key);
    const fixedValue = source[KEYS.fixed_value];
    const meanings = member[KEYS.meanings];
    if (fixedValue !== undefined) {
      if (answer !== undefined) formInvalid(key, reasons.not_answerable);
      this.ports.registry.record(baseInput(context, member, required, states.fixed, { binding: { kind: bindings.value, value: fixedValue } }));
      return;
    }
    const allowed = await this.ports.catalog.allowedValues(source);
    const refused = memberRefusals(context.loaded.document, member[KEYS.member]).map(({ value }) => value);
    const shown = await this.ports.forms.offeredValues(source, refused);
    const withheld = refused.length > 0 && shown.current.length === 0;
    const instruction = context.form.instruction?.(member[KEYS.member]);
    const question = (): Question => this.ports.forms.fixedQuestion(context, member, source, shown, instruction);
    if (answer !== undefined) {
      if (answer.value === undefined) formInvalid(key, reasons.value_required);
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
      this.ports.registry.record(baseInput(context, member, required, states.stated, { binding: { kind: bindings.value, value }, ...answered, ...(changed ? { mapped_from: given } : {}) }));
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
      this.ports.fixedOptions.set(key, { view: { ...shown.view, ...(takesEachElement(member, source) ? { each_element: true } : {}), ...aloneView(member) }, ...(meanings === undefined ? {} : { meanings }), ...(instruction === undefined ? {} : { instruction }) });
      this.ports.registry.record(baseInput(context, member, required, states.left_out));
      return;
    }
    this.ask(context, member, required, question());
  }

  private ask(context: StepContext, member: ValueMember, required: boolean, question: Question): void {
    this.ports.registry.record(baseInput(context, member, required, states.unresolved));
    this.ports.feedback.ask(question);
  }
}
