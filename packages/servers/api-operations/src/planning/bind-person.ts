import { checkEncoded, checkStated, checkStatedElements, personQuestion, statesForm, takesFile, takesFileSet, type PersonPrompt } from "./input-forms.js";
import { ref, type StepContext } from "./step-context.js";
import { KEYS, type ValueMember, type JsonValue } from "@spotultra/server-core";
import { bindings, states } from "./codes.js";
import { planningConfig } from "./config.js";
import { formInvalid, selectedSet } from "./request.js";
import { memberForms } from "./question-shape.js";
import type { Binding, FileAnswer, FileUse, LookupAdvice, MemberForms, PlanInput, Question, UncheckedValue } from "./types.js";
import type { PlanAnswers } from "./build-answers.js";
import type { PlanSets } from "./build-sets.js";
import type { PlanInputRegistry } from "./build-state.js";
import { baseInput } from "./input-facts.js";
import type { PlanInputRelations } from "./build-input-relations.js";

const { errors } = planningConfig;
const reasons = errors.reasons;

export type PersonOptions = PersonPrompt & Partial<LookupAdvice>;

export function uncheckedInput(member: ValueMember, options: Partial<UncheckedValue>): Pick<PlanInput, "unchecked"> {
  if (member[KEYS.lookup] === undefined && member[KEYS.existing] === undefined) return {};
  return { unchecked: { lists: [...options.lists ?? []] } };
}

export type PersonBinding = (context: StepContext, member: ValueMember, required: boolean, exact: boolean, options?: PersonOptions) => void;

interface PersonBindingsContext {
  readonly registry: Pick<PlanInputRegistry, "record">;
  readonly answers: Pick<PlanAnswers, "answer">;
  readonly sets: Pick<PlanSets, "select">;
  readonly relations: Pick<PlanInputRelations, "deferFromRecord" | "deferQualifier">;
  readonly filled: (key: string) => readonly (FileUse | undefined)[] | undefined;
  readonly personQuestions: { readonly ref: string; readonly step: string; readonly question: Question }[];
}

export class PersonBindings {
  constructor(private readonly ports: PersonBindingsContext) {}

  person(context: StepContext, member: ValueMember, required: boolean, exact: boolean, options: PersonOptions = {}): void {
    const key = ref(context.key, member[KEYS.member]);
    const answer = this.ports.answers.answer(key);
    if (answer !== undefined) {
      if (answer.from_record !== undefined) {
        this.ports.relations.deferFromRecord({ ref: key, step: context.key, set: answer.from_record.set, member: answer.from_record.member });
        this.ports.registry.record(baseInput(context, member, required, states.from_record, { binding: { kind: bindings.from_record, set: answer.from_record.set, member: answer.from_record.member } }));
        return;
      }
      if (answer.set !== undefined) {
        const named = answer.set;
        if (selectedSet(named) || exact || !takesFileSet(context, member)) formInvalid(key, reasons.file_set_not_allowed);
        const chosen = { ref: key, step: context.key, fills: false };
        this.ports.sets.select(chosen);
        this.ports.registry.record(baseInput(context, member, required, states.set, { binding: { kind: bindings.set, step: key, where: [], files: named } }));
        return;
      }
      const { files } = answer;
      if (files !== undefined && (exact || !takesFile(context, member))) formInvalid(key, reasons.file_not_allowed);
      if (answer.file !== undefined) {
        if (exact || !takesFile(context, member)) formInvalid(key, reasons.file_not_allowed);
        this.ports.registry.record(baseInput(context, member, required, states.stated, { binding: { kind: bindings.file, ...this.ports.filled(key)?.[0] ?? { path: answer.file.path } } }));
        return;
      }
      if (files !== undefined && answer.value === undefined) {
        this.ports.registry.record(baseInput(context, member, required, states.stated, { binding: this.fileList(key, files, []) }));
        return;
      }
      if (answer.value === undefined) formInvalid(key, reasons.value_required);
      const stated = answer.per_element === true && Array.isArray(answer.value) ? answer.value.filter((value) => value !== null) : [answer.value];
      checkStated(context, member, key, answer.value, stated, exact, options.remedy);
      checkStatedElements(context, member, key, answer.value, options.remedy);
      checkEncoded(member, key, answer.value, (other) => this.ports.answers.answer(ref(context.key, other))?.value);
      this.ports.registry.record(baseInput(context, member, required, states.stated, { binding: files === undefined ? { kind: bindings.value, value: answer.value } : this.fileList(key, files, Array.isArray(answer.value) ? answer.value : []), ...uncheckedInput(member, options) }));
      return;
    }
    if (member[KEYS.qualifies] !== undefined) this.ports.relations.deferQualifier({ ref: key, context, member, prompt: options });
    if (!required) { this.ports.registry.record(baseInput(context, member, required, states.left_out)); return; }
    this.ports.registry.record(baseInput(context, member, required, states.unresolved));
    this.ports.personQuestions.push({ ref: key, step: context.key, question: personQuestion(context, member, undefined, options) });
  }

  answerForms(context: StepContext, member: ValueMember): MemberForms | undefined {
    return statesForm(context, member) ? memberForms(personQuestion(context, member)) : undefined;
  }

  private fileList(key: string, files: readonly (FileAnswer | undefined)[], written: readonly JsonValue[]): Binding {
    const filled = this.ports.filled(key);
    return { kind: bindings.files, files: files.map((use, index) => filled?.[index] ?? (use === undefined ? { content: written[index] ?? null } : { path: use.path })) };
  }
}
