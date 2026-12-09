import { lookupQuestion, matchNames, selectSpec } from "./identity-inputs.js";
import { inputLabel } from "./input-forms.js";
import { ref, type StepContext } from "./step-context.js";
import { KEYS, interleave, isArrayMember, type Lookup, type ValueMember } from "@spotultra/server-core";
import { bindings, roles, states } from "./codes.js";
import { planningConfig } from "./config.js";
import { formInvalid } from "./request.js";
import type { PlanningCorpus } from "./types.js";
import type { PlanCatalog } from "./build-catalog.js";
import type { PlanAnswers } from "./build-answers.js";
import type { PlanGraph } from "./build-graph.js";
import type { PlanInputRegistry, PlanFeedback } from "./build-state.js";
import { baseInput } from "./input-facts.js";
import type { Known } from "./build-types.js";
import type { PersonBinding } from "./bind-person.js";

const { errors, texts, words } = planningConfig;
const reasons = errors.reasons;
const answered = { answered: true } as const;

export interface GapBindingsContext {
  readonly corpus: Pick<PlanningCorpus, "lookupEnabled" | "operation">;
  readonly registry: Pick<PlanInputRegistry, "record">;
  readonly answers: Pick<PlanAnswers, "answer" | "given" | "lookupKind" | "markUsed">;
  readonly catalog: Pick<PlanCatalog, "listOf">;
  readonly graph: Pick<PlanGraph, "defer">;
  readonly feedback: Pick<PlanFeedback, "ask" | "block">;
  readonly unanswerable: Set<string>;
  readonly person: PersonBinding;
}

export class GapBindings {
  constructor(private readonly ports: GapBindingsContext) {}

  private async lookup(context: StepContext, member: ValueMember, required: boolean, lookup: Lookup, known: Known): Promise<void> {
    const key = ref(context.key, member[KEYS.member]);
    const given = Object.hasOwn(this.ports.answers.given, key) ? this.ports.answers.given[key]! : undefined;
    const named = given?.match !== undefined;
    const by = inputLabel(context, lookup[KEYS.by]);
    const kind = await this.ports.answers.lookupKind(context, lookup[KEYS.by], known);
    if (given !== undefined && !named) {
      const listed = kind !== undefined && Object.hasOwn(lookup[KEYS.sources], String(kind)) ? lookup[KEYS.sources][String(kind)] : undefined;
      const remedy = listed === undefined ? "" : await this.ports.corpus.lookupEnabled(listed[KEYS.operation]) ? interleave(reasons.lookup_name_with_match, [matchNames(listed).join(texts.list_separator)]) : texts.sentence_separator + this.lookupOff(context, member, String(kind));
      this.ports.person(context, member, required, true, undefined, remedy);
      return;
    }
    if (kind === undefined) {
      if (named) formInvalid(key, reasons.lookup_kind_first + by);
      const sibling = context.loaded.document[KEYS.members].find((entry) => entry[KEYS.member] === lookup[KEYS.by]);
      const asked = sibling?.[KEYS.required] === true || ["awaiting", "required"].includes(known.choices.get(lookup[KEYS.by]) ?? "");
      if (required && asked) { this.ports.registry.record(baseInput(context, member, required, states.awaiting_choice)); return; }
      this.ports.person(context, member, required, true);
      return;
    }
    const source = Object.hasOwn(lookup[KEYS.sources], String(kind)) ? lookup[KEYS.sources][String(kind)] : undefined;
    if (source === undefined) {
      if (named) formInvalid(key, interleave(reasons.lookup_no_list, [String(kind), Object.keys(lookup[KEYS.sources]).join(texts.list_separator)]));
      this.ports.person(context, member, required, true);
      return;
    }
    if (!await this.ports.corpus.lookupEnabled(source[KEYS.operation])) {
      if (named) formInvalid(key, this.lookupOff(context, member, String(kind)));
      this.ports.person(context, member, required, true, this.lookupOff(context, member, String(kind)));
      return;
    }
    if (given === undefined) {
      if (!required) { this.ports.registry.record(baseInput(context, member, required, states.left_out)); return; }
      this.ports.registry.record(baseInput(context, member, required, states.unresolved));
      this.ports.feedback.ask(lookupQuestion(context, member, kind, source));
      return;
    }
    this.ports.answers.markUsed(key);
    const spec = selectSpec(key, given, source, (source) => this.ports.catalog.listOf(source));
    this.ports.registry.record(baseInput(context, member, required, states.stated, { binding: { kind: bindings.select, ...spec }, ...answered }));
    this.ports.graph.defer({ ref: key, consumer: context.key, depth: context.depth, kind: member[KEYS.kind], source, role: roles.lookup });
  }

  private lookupOff(context: StepContext, member: ValueMember, kind: string): string {
    const signInName = member[KEYS.sign_in_name];
    const taking = signInName?.[KEYS.for] === kind ? signInName[KEYS.operations] : [];
    const named = taking.map((id) => interleave(texts.operation_named, [id, this.ports.corpus.operation(id)?.name ?? ""])).join(texts.list_separator);
    return taking.length ? interleave(texts.gap_lookup_off_by_name, [inputLabel(context, member[KEYS.member]), kind, named]) : interleave(texts.gap_lookup_off, [inputLabel(context, member[KEYS.member]), kind]);
  }

  async gap(context: StepContext, member: ValueMember, required: boolean, known: Known): Promise<void> {
    const key = ref(context.key, member[KEYS.member]);
    if ((member[KEYS.gap] ?? "").startsWith(words.external_gap_prefix)) {
      const lookup = member[KEYS.lookup];
      if (lookup !== undefined && !isArrayMember(member[KEYS.member])) return this.lookup(context, member, required, lookup, known);
      this.ports.person(context, member, required, true);
      return;
    }
    if (this.ports.answers.answer(key) !== undefined) formInvalid(key, reasons.not_answerable);
    this.ports.registry.record(baseInput(context, member, required, required ? states.blocked : states.left_out));
    this.ports.unanswerable.add(key);
    if (required) this.ports.feedback.block(key, member[KEYS.kind], interleave(texts.blocked_gap, [member[KEYS.gap] ?? ""]));
  }
}
