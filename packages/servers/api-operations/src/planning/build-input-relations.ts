import { checkSameAsTarget, recordMembersFor } from "./identity-inputs.js";
import { personQuestion, type PersonPrompt } from "./input-forms.js";
import { ref, type StepContext } from "./step-context.js";
import { KEYS, interleave, memberName, shortMember, sourcesConfig, shared, type IdentitySource, type ListEntry, type ValueMember } from "@spotultra/server-core";
import { bindings, states } from "./codes.js";
import { planningConfig } from "./config.js";
import { formInvalid, offeredMembers } from "./request.js";
import type { Binding, InputState, PlanInput, Question } from "./types.js";
import type { PlanGraph } from "./build-graph.js";
import type { PlanSets } from "./build-sets.js";
import type { PlanInputRegistry, PlanFeedback } from "./build-state.js";
import { selectionRecordMembers, selectionShortMember } from "./build-facts.js";

const { errors, texts } = planningConfig;
const reasons = errors.reasons;

type SameAsRelation = { readonly ref: string; readonly target: string };
type RecordMemberRelation = { readonly ref: string; readonly anchor: string; readonly member: string; readonly listOf: (source: IdentitySource) => ListEntry | undefined };
type FromRecordRelation = { readonly ref: string; readonly step: string; readonly set: string; readonly member: string };
type QualifierRelation = { readonly ref: string; readonly context: StepContext; readonly member: ValueMember; readonly prompt?: PersonPrompt };
type HandOverContextRelation = { readonly consumer: string; readonly producer: string; readonly context: readonly { readonly input: string; readonly from_producer: string }[] };
type ProducerContextRelation = { readonly consumer: string; readonly producer: string; readonly context: readonly { readonly input: string; readonly from?: string }[] };

export class PlanInputRelations {
  private readonly _sameAs: SameAsRelation[] = [];
  private readonly _fromRecord: FromRecordRelation[] = [];
  private readonly _recordMembers: RecordMemberRelation[] = [];
  private readonly _qualifiers: QualifierRelation[] = [];
  private readonly _handOverContexts: HandOverContextRelation[] = [];
  private readonly _producerContexts: ProducerContextRelation[] = [];

  constructor(private readonly registry: Pick<PlanInputRegistry, "byRef" | "replace">, private readonly graph: Pick<PlanGraph, "steps">, private readonly sets: Pick<PlanSets, "compatible" | "groupOf" | "holdsList" | "identitySources" | "resolveSameAs" | "sameAsCandidates">, private readonly feedback: Pick<PlanFeedback, "attempt" | "questions" | "removeAt">, private readonly personQuestions: { readonly ref: string; readonly step: string; readonly question: Question }[]) {}

  deferSameAs(entry: SameAsRelation): void { this._sameAs.push(entry); }
  deferFromRecord(entry: FromRecordRelation): void { this._fromRecord.push(entry); }
  deferRecordMember(entry: RecordMemberRelation): void { this._recordMembers.push(entry); }
  deferQualifier(entry: QualifierRelation): void { this._qualifiers.push(entry); }
  deferHandOverContext(entry: HandOverContextRelation): void { this._handOverContexts.push(entry); }
  deferProducerContext(entry: ProducerContextRelation): void { this._producerContexts.push(entry); }

  async finishBeforeSets(): Promise<void> {
    this.finishProducerContexts();
    this.finishHandOverContexts();
    for (const entry of this._sameAs) await this.feedback.attempt(() => this.finishSameAs(entry));
    for (const entry of this._recordMembers) await this.feedback.attempt(() => this.finishRecordMember(entry));
  }

  async finishAfterSets(): Promise<void> {
    for (const entry of this._fromRecord) await this.feedback.attempt(() => this.finishFromRecord(entry));
    this.finishQualifiers();
  }

  private finishHandOverContexts(): void {
    const sections = new Set(Object.keys(sourcesConfig.addresses.request_sections));
    for (const entry of this._handOverContexts) {
      for (const binding of entry.context) {
        const key = ref(entry.consumer, binding[KEYS.input]);
        const consumer = this.registry.byRef.get(key);
        if (consumer === undefined || consumer.state !== states.unresolved && consumer.state !== states.left_out) continue;
        const section = binding[KEYS.from_producer].slice(0, binding[KEYS.from_producer].indexOf(shared.addresses.location_separator));
        const value: Binding = sections.has(section) ? { kind: bindings.context, ref: ref(entry.producer, binding[KEYS.from_producer]) } : { kind: bindings.hand_over, step: entry.producer, returns: binding[KEYS.from_producer] };
        this.registry.replace({ ...consumer, state: value.kind === bindings.context ? states.context : states.supplied_by_step, binding: value });
        for (let index = this.feedback.questions.length - 1; index >= 0; index -= 1) if (this.feedback.questions[index]!.ref === key) this.feedback.removeAt(index);
        for (let index = this.personQuestions.length - 1; index >= 0; index -= 1) if (this.personQuestions[index]!.ref === key) this.personQuestions.splice(index, 1);
      }
    }
  }

  private finishProducerContexts(): void {
    const settled = (input: PlanInput): boolean => input.state !== states.unresolved && input.state !== states.left_out;
    const unask = (key: string): void => {
      for (let index = this.feedback.questions.length - 1; index >= 0; index -= 1) if (this.feedback.questions[index]!.ref === key) this.feedback.removeAt(index);
      for (let index = this.personQuestions.length - 1; index >= 0; index -= 1) if (this.personQuestions[index]!.ref === key) this.personQuestions.splice(index, 1);
    };
    for (const entry of this._producerContexts) {
      for (const binding of entry.context) {
        const from = binding[KEYS.from];
        if (from === undefined) continue;
        const producerRef = ref(entry.producer, binding[KEYS.input]);
        const consumerRef = ref(entry.consumer, from);
        const producer = this.registry.byRef.get(producerRef);
        const consumer = this.registry.byRef.get(consumerRef);
        if (producer === undefined || consumer === undefined) continue;
        if (!settled(producer) && (settled(consumer) || consumer.state === states.unresolved)) {
          this.registry.replace({ ...producer, state: states.context, binding: { kind: bindings.context, ref: consumerRef } });
          unask(producerRef);
        } else if (settled(producer) && consumer.state === states.unresolved) {
          this.registry.replace({ ...consumer, state: states.context, binding: { kind: bindings.context, ref: producerRef } });
          unask(consumerRef);
        }
      }
    }
  }

  private finishSameAs(entry: SameAsRelation): void {
    const target = this.registry.byRef.get(entry.target);
    const source = this.sets.identitySources.get(entry.ref)!;
    if (this.registry.byRef.get(this.sets.resolveSameAs(entry.ref))?.binding?.kind === bindings.same_as) formInvalid(entry.ref, texts.selection_dependency_cycle);
    checkSameAsTarget(entry.ref, entry.target, target, this.sets.compatible(source, this.sets.identitySources.get(entry.target)), () => this.sets.sameAsCandidates(entry.ref, source));
  }

  private finishRecordMember(entry: RecordMemberRelation): void {
    const source = this.sets.identitySources.get(entry.ref)!;
    const anchor = this.registry.byRef.get(entry.anchor);
    const anchorSource = this.sets.identitySources.get(entry.anchor);
    const names = anchor !== undefined && anchor.ref !== entry.ref && anchorSource !== undefined && !this.sets.holdsList(anchor.ref) && (anchor.binding?.kind === bindings.select || anchor.state === states.unresolved);
    const members = names ? recordMembersFor(anchorSource, entry.listOf(anchorSource), source) : [];
    const full = names ? members.find((candidate) => shortMember(anchorSource[KEYS.records], candidate) === entry.member) : undefined;
    if (!names || full === undefined) formInvalid(entry.ref, reasons.record_member_target, offeredMembers(names ? members.map((candidate) => shortMember(anchorSource[KEYS.records], candidate)) : []), entry.anchor);
    const input = this.registry.byRef.get(entry.ref)!;
    this.registry.replace({ ...input, binding: { kind: bindings.same_record, anchor: entry.anchor, record_member: full } });
  }

  private finishFromRecord(entry: FromRecordRelation): void {
    const group = this.sets.groupOf(entry.step);
    const set = group.find((candidate) => candidate.ref === entry.set || candidate.source_ref === entry.set);
    const step = this.graph.steps.get(entry.step);
    const members = set === undefined ? [] : selectionRecordMembers(set);
    const full = set === undefined ? undefined : members.find((candidate) => selectionShortMember(set, candidate) === entry.member);
    if (set === undefined || step?.repeat !== group.at(-1)?.ref || full === undefined) {
      formInvalid(entry.ref, reasons.from_record_target, offeredMembers(set === undefined ? [] : members.map((candidate) => selectionShortMember(set, candidate))), entry.set);
    }
    const input = this.registry.byRef.get(entry.ref)!;
    this.registry.replace({ ...input, binding: { kind: bindings.from_record, set: entry.set, member: full } });
  }

  private finishQualifiers(): void {
    for (const entry of this._qualifiers) {
      const input = this.registry.byRef.get(entry.ref);
      if (input === undefined || input.state !== states.left_out) continue;
      const supplied = (entry.member[KEYS.qualifies] ?? []).filter((qualified) => {
        const target = this.registry.byRef.get(ref(entry.context.key, qualified));
        return target !== undefined && !([states.left_out, states.not_chosen, states.awaiting_choice, states.blocked] as readonly InputState[]).includes(target.state);
      });
      if (!supplied.length) continue;
      this.registry.replace({ ...input, state: states.unresolved });
      const why = interleave(texts.why_qualifies, [supplied.map(memberName).join(texts.list_separator)]);
      this.personQuestions.push({ ref: entry.ref, step: entry.context.key, question: { ...personQuestion(entry.context, entry.member, why, entry.prompt), note: why } });
    }
  }
}
