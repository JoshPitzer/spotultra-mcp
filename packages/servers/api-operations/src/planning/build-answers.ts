import { inputLabel, takesFile } from "./input-forms.js";
import { ref, type StepContext } from "./step-context.js";
import { KEYS, isObject, requestAddress, shared, type Choice, type FixedSource, type JsonObject, type JsonValue, type ValueMember } from "@spotultra/server-core";
import { bindings, choiceApplies, choiceRules, choiceStatuses, ownerships, valueKinds } from "./codes.js";
import { planningConfig } from "./config.js";
import { fileAnswer, refuse, formInvalid, offeredMembers } from "./request.js";
import type { Answer, FileAnswer, PlanRequest, WrittenList, Question, UnopenedChoice } from "./types.js";
import { fittingValues, mapAllowedValue } from "./words.js";
import { CredentialInputs } from "./credential-inputs.js";
import type { PlanCatalog } from "./build-catalog.js";
import type { PlanForms } from "./build-forms.js";
import type { PlanFeedback } from "./build-state.js";
import { elementValue, elementKey } from "./input-facts.js";
import type { ChoiceStatus, Known } from "./build-types.js";
import { atIndex, matchLeaves, memberAt, soleForm } from "./element-answers.js";

const { errors, refs, texts } = planningConfig;
const reasons = errors.reasons;
const bodyPrefix = refs.body_section + shared.addresses.location_separator;
const writable: readonly string[] = [valueKinds.person, valueKinds.fixed_values, valueKinds.option];

export class PlanAnswers {
  private readonly _given: Record<string, Answer>;
  private readonly _used = new Set<string>();
  private readonly _copies = new Map<string, readonly string[]>();
  private readonly _credentials: CredentialInputs;
  private readonly _unopened = new Map<string, { readonly choice: UnopenedChoice; readonly dormant: boolean }>();
  private readonly _writtenLists: WrittenList[] = [];
  private readonly _writtenListOf = new Map<string, string>();
  private readonly _setAside: { readonly owner: string; readonly members: ReadonlySet<string> }[] = [];

  get given(): Readonly<Record<string, Answer>> { return this._given; }
  get credentials(): CredentialInputs { return this._credentials; }
  get unopened(): readonly UnopenedChoice[] { return [...this._unopened.values()].map(({ choice }) => choice); }
  get writtenLists(): readonly WrittenList[] { return this._writtenLists; }

  constructor(private readonly request: Pick<PlanRequest, "answers">, private readonly forms: Pick<PlanForms, "choiceQuestion" | "clarify">, private readonly feedback: Pick<PlanFeedback, "ask">, private readonly catalog: Pick<PlanCatalog, "allowedValues">) {
    this._given = { ...request.answers };
    this._credentials = new CredentialInputs(this._given);
  }

  markUsed(key: string): void { this._used.add(key); }
  wasUsed(key: string): boolean { return this._used.has(key) || (this._copies.get(key) ?? []).some((copy) => this._used.has(copy)); }

  dormant(step: string, at: string): boolean { return this._unopened.get(ref(step, refs.choice_marker + at))?.dormant === true; }

  setAside(owner: string, members: ReadonlySet<string>): void { if (members.size) this._setAside.push({ owner, members }); }

  get unused(): readonly string[] {
    return Object.keys(this.request.answers).filter((key) => !this.wasUsed(key) && [key, ...this._copies.get(key) ?? []].some((copy) => this._setAside.some(({ owner, members }) => {
      const prefix = ref(owner, "");
      return copy.startsWith(prefix) && members.has(copy.slice(prefix.length).split(refs.separator)[0]!);
    })));
  }

  private setGiven(key: string, answer: Answer): void { this._given[key] = answer; }

  inherit(member: string, step: string): void {
    const prefix = ref(member, "");
    const own: readonly string[] = [refs.element_marker, refs.lookup_list_marker];
    for (const [key, answer] of Object.entries(this.request.answers)) {
      const rest = key.startsWith(prefix) ? key.slice(prefix.length) : undefined;
      if (rest === undefined || own.some((marker) => rest.startsWith(marker))) continue;
      const copy = ref(step, rest);
      this._copies.set(key, [...this._copies.get(key) ?? [], copy]);
      if (!Object.hasOwn(this._given, copy)) this.setGiven(copy, answer);
    }
  }

  peek(key: string): Answer | undefined {
    return Object.hasOwn(this._given, key) ? this._given[key] : undefined;
  }

  answer(key: string): Answer | undefined {
    const found = this.peek(key);
    if (found !== undefined) this._used.add(key);
    return found;
  }

  choiceStatus(context: StepContext, presets: Map<string, { value: JsonValue; answer?: Answer }>): Map<string, ChoiceStatus> {
    const status = new Map<string, ChoiceStatus>();
    const isAnswered = (member: string): boolean => Object.hasOwn(this._given, ref(context.key, member)) || context.bound.has(member);
    const mark = (member: string, value: ChoiceStatus): void => {
      const current = status.get(member);
      if (current === choiceStatuses.not_chosen || current === choiceStatuses.awaiting && value !== choiceStatuses.not_chosen) return;
      status.set(member, value);
    };
    const known = (member: string): JsonValue | undefined => {
      const preset = presets.get(member);
      if (preset !== undefined) return preset.value;
      const bound = context.bound.get(member);
      return bound === undefined ? this._given[ref(context.key, member)]?.value : bound.kind === bindings.value ? bound.value : undefined;
    };
    const depth = (choice: Choice): number => {
      const selectedBy = choice[KEYS.selected_by];
      return typeof selectedBy === "object" ? context.form.scopeDepth?.(selectedBy[KEYS.member]) ?? 0 : 0;
    };
    for (const choice of [...context.loaded.document[KEYS.choices] ?? []].sort((left, right) => depth(left) - depth(right))) {
      const choiceRef = ref(context.key, refs.choice_marker + choice[KEYS.at]);
      const all = choice[KEYS.branches].flatMap((branch) => branch[KEYS.members]);
      const names = this.branchNames(choice);
      const selectedBy = choice[KEYS.selected_by];
      const discriminator = typeof selectedBy === "object" ? selectedBy : undefined;
      const scoped = discriminator === undefined ? undefined : context.form.scope?.(discriminator[KEYS.member], known);
      if (scoped?.state === "outside") { for (const member of scoped.outside) mark(member, choiceStatuses.not_chosen); continue; }
      const given = this.answer(choiceRef);
      if (scoped?.state === "undecided") { for (const member of all) mark(member, choiceStatuses.awaiting); continue; }
      const elsewhere = given !== undefined && this.branchIndex(choice, given.branch ?? null) < 0 && (context.loaded.document[KEYS.choices] ?? []).some((other) => other !== choice && other[KEYS.at] === choice[KEYS.at] && this.branchIndex(other, given.branch ?? null) >= 0);
      const branchAnswer = elsewhere ? undefined : given;
      const discriminatorAnswered = discriminator !== undefined && isAnswered(discriminator[KEYS.member]);
      const active = choice[KEYS.applies] === choiceApplies.always || branchAnswer !== undefined || discriminatorAnswered || all.some(isAnswered);
      const unopened = (dormant: boolean): void => { this._unopened.set(choiceRef, { choice: { ref: choiceRef, step: context.key, ...(discriminator?.[KEYS.ownership] === ownerships.person_owned ? { selected_by: discriminator[KEYS.member] } : {}), branches: names, members: all }, dormant }); for (const member of all) mark(member, choiceStatuses.not_chosen); };
      if (!active) { unopened(true); continue; }
      const chosen = new Set<number>();
      if (branchAnswer !== undefined) {
        const index = this.branchIndex(choice, branchAnswer.branch ?? null);
        if (index < 0) {
          const reason = fittingValues(branchAnswer.branch ?? null, names).length > 1 ? "fits_several" : "fits_none";
          for (const member of all) mark(member, choiceStatuses.awaiting);
          if (discriminator !== undefined) mark(discriminator[KEYS.member], choiceStatuses.awaiting);
          this.feedback.ask(this.forms.choiceQuestion(context, choice, this.forms.clarify(inputLabel(context, choice[KEYS.at]), [branchAnswer.branch ?? null], names, undefined, reason).clarify as JsonObject));
          continue;
        }
        chosen.add(index);
        const value = choice[KEYS.branches][index]![KEYS.value];
        if (discriminator !== undefined && value !== undefined && !discriminatorAnswered) presets.set(discriminator[KEYS.member], { value, answer: branchAnswer });
      }
      if (discriminator !== undefined && discriminatorAnswered && discriminator[KEYS.ownership] === ownerships.person_owned) {
        const given = this._given[ref(context.key, discriminator[KEYS.member])]?.value;
        const values = choice[KEYS.branches].map((branch) => branch[KEYS.value] ?? null);
        const mapped = given === undefined ? undefined : mapAllowedValue(given, values);
        const index = values.findIndex((value) => value === mapped);
        if (index >= 0) chosen.add(index);
      }
      if (discriminator === undefined || discriminator[KEYS.ownership] === ownerships.derived) {
        choice[KEYS.branches].forEach((branch, index) => { if (branch[KEYS.members].some(isAnswered)) chosen.add(index); });
      }
      if (chosen.size > 1 && choice[KEYS.choose] !== choiceRules.at_least_one) refuse(errors.branch_conflict, [choiceRef]);
      if (discriminator !== undefined && discriminator[KEYS.ownership] === ownerships.derived && !discriminatorAnswered && chosen.size === 1 && !presets.has(discriminator[KEYS.member])) {
        const value = choice[KEYS.branches][[...chosen][0]!]![KEYS.value];
        if (value !== undefined) presets.set(discriminator[KEYS.member], { value });
      }
      if (chosen.size === 0) {
        if (choice[KEYS.choose] === choiceRules.at_most_one) { unopened(false); continue; }
        for (const member of all) mark(member, choiceStatuses.awaiting);
        if (discriminator !== undefined) mark(discriminator[KEYS.member], choiceStatuses.awaiting);
        this.feedback.ask(this.forms.choiceQuestion(context, choice));
        continue;
      }
      choice[KEYS.branches].forEach((branch, index) => {
        if (chosen.has(index)) { for (const member of branch[KEYS.members]) mark(member, branch[KEYS.required].includes(member) ? choiceStatuses.required : choiceStatuses.free); }
        else for (const member of branch[KEYS.members]) if (!choice[KEYS.branches].some((other, at) => chosen.has(at) && other[KEYS.members].includes(member))) mark(member, choiceStatuses.not_chosen);
      });
    }
    return status;
  }

  private branchNames(choice: Choice): JsonValue[] {
    return choice[KEYS.branches].map((branch) => branch[KEYS.name] ?? branch[KEYS.value] ?? null);
  }

  private branchIndex(choice: Choice, given: JsonValue): number {
    const names = this.branchNames(choice);
    const mapped = mapAllowedValue(given, names);
    return mapped === undefined ? -1 : names.findIndex((name) => name === mapped);
  }

  elementLists(context: StepContext): void {
    const marker = refs.element_list_marker;
    const written = new Map<string, ValueMember[]>();
    const mixed = new Set<string>();
    for (const member of context.loaded.document[KEYS.members]) {
      const at = member[KEYS.member].indexOf(marker);
      if (at < 0 || requestAddress(member[KEYS.member])?.section !== refs.body_section) continue;
      const list = member[KEYS.member].slice(0, at);
      if (member[KEYS.kind] === valueKinds.from_inputs) continue;
      if (!writable.includes(member[KEYS.kind])) { mixed.add(list); continue; }
      written.set(list, [...written.get(list) ?? [], member]);
    }
    for (const list of mixed) written.delete(list);
    const short = (list: string, member: ValueMember): string => member[KEYS.member].slice(list.length + marker.length);
    for (const [list, members] of written) {
      const key = ref(context.key, list);
      const files = members.filter((member) => takesFile(context, member));
      const answer = Object.hasOwn(this.request.answers, key) ? this.request.answers[key] : undefined;
      if (answer === undefined) {
        this._writtenLists.push({ ref: key, members: members.map((member) => short(list, member)), ...(files.length ? { files: files.map((member) => short(list, member)) } : {}) });
        const leaves = members.map((member) => ref(context.key, member[KEYS.member]));
        this.indexWrittenList(key, leaves);
        this.singleValuesAsElements(leaves);
        continue;
      }
      this._used.add(key);
      if (answer.elements === undefined) formInvalid(key, reasons.elements_not_list, offeredMembers([...written.keys()], bodyPrefix));
      const names = members.map((member) => short(list, member));
      const top = new Set([...names, ...names.map(elementKey)]);
      for (const element of answer.elements) if (!Object.keys(element).every((name) => top.has(name))) formInvalid(key, reasons.elements_members, offeredMembers(names));
      for (const member of members) {
        const values = answer.elements.map((element) => elementValue(element, short(list, member)));
        if (values.every((value) => value === undefined)) continue;
        if (values.some((value) => value !== undefined && soleForm(value)?.form === planningConfig.answers.modes.returned)) formInvalid(key, reasons.returned_in_list);
        const uses = values.map((value) => this.elementFile(key, value));
        const leaf = ref(context.key, member[KEYS.member]);
        if (uses.some((use) => use !== undefined)) {
          if (!uses.every((use) => use !== undefined) || !files.includes(member)) formInvalid(key, reasons.elements_file, offeredMembers(files.map((entry) => short(list, entry))));
          this.setGiven(leaf, { files: uses as FileAnswer[] });
          continue;
        }
        const placed = values.map((value, index) => matchLeaves(key, value ?? null, [index]));
        const matches = placed.flatMap((entry) => entry.matches);
        if (matches.length && member[KEYS.lookup] === undefined) formInvalid(key, reasons.match_no_lookup);
        this.setGiven(leaf, { value: placed.map((entry) => entry.value), per_element: true, ...(matches.length ? { matches } : {}) });
      }
    }
    const identities = new Set(context.loaded.document[KEYS.members].filter((member) => member[KEYS.kind] === valueKinds.identity || member[KEYS.lookup] !== undefined).map((member) => ref(context.key, member[KEYS.member])));
    const unknown = Object.entries(this.request.answers).find(([key, answer]) => answer.elements !== undefined && !identities.has(key) && key.startsWith(context.key + refs.separator) && !this._used.has(key) && !key.slice(context.key.length + refs.separator.length).includes(refs.separator));
    if (unknown !== undefined) formInvalid(unknown[0], reasons.elements_not_list, offeredMembers([...written.keys()], bodyPrefix));
  }

  private elementFile(key: string, value: JsonValue | undefined): FileAnswer | undefined {
    const sole = value === undefined ? undefined : soleForm(value);
    return sole?.form === refs.file_key && (typeof sole.raw === "string" || isObject(sole.raw)) ? fileAnswer(sole.raw, key) : undefined;
  }

  writtenListOf(leaf: string): string | undefined {
    return this._writtenListOf.get(leaf);
  }

  private indexWrittenList(key: string, leaves: readonly string[]): void {
    for (const leaf of leaves) this._writtenListOf.set(leaf, key);
  }

  private singleValuesAsElements(leaves: readonly string[]): void {
    const answered = leaves.flatMap((leaf) => {
      const given = this._given[leaf];
      return given?.value === undefined ? [] : [{ leaf, given, value: given.value }];
    });
    if (answered.some((entry) => Array.isArray(entry.value))) return;
    for (const { leaf, given, value } of answered) if (!isObject(value)) this.setGiven(leaf, { ...given, value: [value], per_element: true });
  }

  writtenListQuestion(question: Question): Question {
    const list = this.writtenListOf(question.ref);
    return list === undefined ? question : { ...question, answer_forms: { ...question.answer_forms, [planningConfig.answers.answer_forms.written_list]: list } };
  }

  async lookupKind(context: StepContext, by: string, known: Known, at: readonly number[]): Promise<JsonValue | undefined> {
    const own = memberAt(by, at);
    const preset = known.presets.get(by);
    if (preset !== undefined) return atIndex(preset.value, own);
    const bound = context.bound.get(by);
    if (bound?.kind === bindings.value) return atIndex(bound.value, own);
    const sibling = context.loaded.document[KEYS.members].find((entry) => entry[KEYS.member] === by);
    const given = atIndex(this._given[ref(context.key, by)]?.value, own);
    if (sibling?.[KEYS.kind] !== valueKinds.fixed_values) return undefined;
    const source = sibling[KEYS.source] as FixedSource;
    if (source[KEYS.fixed_value] !== undefined) return source[KEYS.fixed_value];
    return given === undefined || given === null ? undefined : mapAllowedValue(given, await this.catalog.allowedValues(source), sibling[KEYS.meanings]);
  }
}
