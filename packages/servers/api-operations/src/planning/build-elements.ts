import { levelsOf } from "./build-facts.js";
import { ref, type StepContext } from "./step-context.js";
import { KEYS, canonicalJson, memberRefusals, ARRAY_MEMBER_PREFIX, shared, type FixedSource, type JsonValue, type ValueMember } from "@spotultra/server-core";
import { valueKinds } from "./codes.js";
import { planningConfig } from "./config.js";
import type { PlanAnswers } from "./build-answers.js";
import type { PlanFeedback } from "./build-state.js";
import type { PlanCatalog } from "./build-catalog.js";
import { atIndex, completed, elementLevels, held, matchLeaves, nesting, placedValue, type Held } from "./element-answers.js";
import { bodyAddress, branchIndex, isWithin, rowOf } from "./input-facts.js";
import { choiceRefAt } from "./references.js";
import { formInvalid } from "./request.js";
import type { Answer, MemberNeed, PlanRequest, WrittenList } from "./types.js";
import { mapAllowedValue } from "./words.js";

const { errors } = planningConfig;
const reasons = errors.reasons;

interface StatedBeside {
  readonly key: string;
  readonly value: JsonValue;
  readonly read: (value: JsonValue) => JsonValue;
}

interface PlanElementsContext {
  readonly request: Pick<PlanRequest, "answers">;
  readonly catalog: Pick<PlanCatalog, "allowedValues">;
  readonly answers: Pick<PlanAnswers, "markUsed" | "peek" | "setGiven">;
  readonly feedback: Pick<PlanFeedback, "attempt">;
}

export class PlanElements {
  private readonly _fills = new Map<string, JsonValue>();
  private readonly _lacking = new Set<string>();
  private readonly _written = new Set<string>();

  constructor(private readonly ports: PlanElementsContext) {}

  fillsIn(key: string): boolean { return this._fills.has(key); }

  lacks(key: string): boolean { return this._lacking.has(key); }

  markWritten(key: string): void { this._written.add(key); }

  written(context: StepContext, address: string): boolean {
    const [list = ""] = address.split(shared.addresses.array_suffix);
    return list !== address && this._written.has(ref(context.key, list));
  }

  async findFills(context: StepContext): Promise<void> {
    for (const member of context.loaded.document[KEYS.members]) {
      const source = member[KEYS.source] as FixedSource;
      const beside = member[KEYS.kind] === valueKinds.fixed_values ? this.besideMembers(context, member) : undefined;
      if (beside?.need === undefined || !beside.members.length || source[KEYS.fixed_value] !== undefined || source[KEYS.applies_to] !== undefined) continue;
      const refused = memberRefusals(context.loaded.document, member[KEYS.member]).map(({ value }) => value);
      const [value, ...others] = (await this.ports.catalog.allowedValues(source)).filter((entry) => !refused.includes(entry));
      if (value !== undefined && !others.length) this._fills.set(ref(context.key, member[KEYS.member]), value);
    }
  }

  private besideMembers(context: StepContext, member: ValueMember): { readonly need?: MemberNeed; readonly members: readonly ValueMember[] } | undefined {
    const need = context.form.need(member[KEYS.member]);
    const row = rowOf(member[KEYS.member]);
    const part = need !== undefined && (row === undefined || need.part.length > row.length) ? need.part : row;
    if (part === undefined || part === bodyAddress("")) return undefined;
    return { ...(need === undefined ? {} : { need }), members: context.loaded.document[KEYS.members].filter((other) => other !== member && isWithin(other[KEYS.member], part)) };
  }

  memberRules(context: StepContext, list: string, members: readonly ValueMember[]): Pick<WrittenList, "by_value" | "optional"> {
    const element = list + ARRAY_MEMBER_PREFIX;
    const optional = new Set<string>();
    const byValue: Record<string, Record<string, string[]>> = {};
    for (const member of members) {
      const name = member[KEYS.member].slice(element.length);
      const need = context.form.need(member[KEYS.member]);
      if (need === undefined) { optional.add(name); continue; }
      if (need.part.startsWith(element)) optional.add(need.part.slice(element.length));
      if (need.when === undefined) continue;
      const selected = byValue[need.when.member.slice(element.length)] ??= {};
      for (const value of need.when.values) (selected[String(value)] ??= []).push(name);
    }
    return { ...(optional.size ? { optional: [...optional] } : {}), ...(Object.keys(byValue).length ? { by_value: byValue } : {}) };
  }

  async complete(context: StepContext): Promise<void> {
    const depth = (member: string): number => { const selector = context.form.need(member)?.when?.member; return selector === undefined ? 0 : depth(selector) + 1; };
    for (const member of [...context.loaded.document[KEYS.members]].sort((left, right) => depth(left[KEYS.member]) - depth(right[KEYS.member]))) {
      await this.ports.feedback.attempt(async () => {
        const beside = this.besideMembers(context, member);
        const fixed = member[KEYS.kind] === valueKinds.fixed_values;
        const completes = fixed && beside?.need !== undefined;
        if (beside === undefined || !completes && !this.written(context, member[KEYS.member])) return;
        const stated = this.statedBeside(context, member, fixed ? await this.ports.catalog.allowedValues(member[KEYS.source] as FixedSource) : [], beside.members.length === 0);
        if (!beside.members.length) this.oneElementEach(context, member, stated);
        if (!beside.members.length && this.ports.answers.peek(ref(context.key, member[KEYS.member])) === undefined) return;
        const given = this.givenBy(context, beside.members);
        if (stated.length || completes && given.length) this.completeMember(context, member, beside.need, given, stated);
      });
    }
  }

  private givenBy(context: StepContext, members: readonly ValueMember[]): Answer[] {
    return members.flatMap((member) => this.ports.answers.peek(ref(context.key, member[KEYS.member])) ?? []);
  }

  private treesOf(answers: readonly Answer[]): Held[] {
    return answers.map((answer) => this.heldBy(answer)).filter((tree) => Array.isArray(tree));
  }

  private oneElementEach(context: StepContext, member: ValueMember, [stated]: readonly StatedBeside[]): void {
    const row = rowOf(member[KEYS.member]);
    const inner = elementLevels(context, member) - levelsOf(member[KEYS.member], shared.addresses.array_suffix);
    if (stated === undefined || row === undefined || nesting(stated.value) !== inner) return;
    const key = ref(context.key, member[KEYS.member]);
    const own = this.heldBy(this.placedAnswer(key));
    const levels = levelsOf(row, shared.addresses.array_suffix) - 1;
    const outer = rowOf(row.slice(0, -shared.addresses.array_suffix.length));
    const trees = outer === undefined ? [] : this.treesOf(this.givenBy(context, context.loaded.document[KEYS.members].filter((other) => isWithin(other[KEYS.member], outer))));
    const value = levels === 0 ? own ?? [stated.value] : completed(own, trees, levels, (_at, held) => held ?? [stated.value]);
    if (value !== undefined) this.place(key, value);
  }

  private place(key: string, given: Held): void {
    const { value, absent, matches } = matchLeaves(key, given, []);
    this.ports.answers.setGiven(key, { value, per_element: true, ...(matches.length ? { matches } : {}), ...(absent.length ? { absent } : {}) });
  }

  private placedAnswer(key: string): Answer | undefined {
    const given = this.ports.answers.peek(key);
    return given?.per_element === true || given?.value === undefined ? given : undefined;
  }

  private statedBeside(context: StepContext, member: ValueMember, allowed: readonly JsonValue[], alone: boolean): StatedBeside[] {
    const key = ref(context.key, member[KEYS.member]);
    const read = (value: JsonValue): JsonValue => Array.isArray(value) ? value.map(read) : mapAllowedValue(value, allowed, member[KEYS.meanings]) ?? value;
    const own = Object.hasOwn(this.ports.request.answers, key) ? this.ports.request.answers[key] : undefined;
    if (!alone && !this.written(context, member[KEYS.member])) return own?.value === undefined || Array.isArray(own.value) ? [] : [{ key, value: own.value, read }];
    const branches = (context.loaded.document[KEYS.choices] ?? []).flatMap((choice) => {
      const selector = choice[KEYS.selected_by];
      const choiceRef = choiceRefAt(context.key, choice[KEYS.at]);
      const branch = typeof selector === "object" && selector[KEYS.member] === member[KEYS.member] ? this.ports.answers.peek(choiceRef)?.branch : undefined;
      return branch === undefined ? [] : [{ key: choiceRef, value: choice[KEYS.branches][branchIndex(choice, branch)]?.[KEYS.value] ?? branch, read }];
    });
    if (own === undefined) return branches;
    if (own.value !== undefined) return [{ key, value: own.value, read }, ...branches];
    if (this.ports.answers.peek(key) !== own) formInvalid(key, reasons.beside_elements);
    return branches;
  }

  private completeMember(context: StepContext, member: ValueMember, need: MemberNeed | undefined, beside: readonly Answer[], stated: readonly StatedBeside[]): void {
    const key = ref(context.key, member[KEYS.member]);
    const levels = levelsOf(member[KEYS.member], shared.addresses.array_suffix);
    const given = this.ports.answers.peek(key);
    const own = stated.some((entry) => entry.key === key) && given === this.ports.request.answers[key] ? undefined : given;
    const when = need?.when;
    const selector = when === undefined ? undefined : this.heldBy(this.ports.answers.peek(ref(context.key, when.member)));
    const applies = (at: readonly number[]): boolean => when === undefined || mapAllowedValue((atIndex(selector, at) ?? null) as JsonValue, when.values) !== undefined;
    const trees = this.treesOf(beside);
    const fill = this._fills.get(key);
    const tree = Array.isArray(own?.value) || own?.files !== undefined ? this.heldBy(own) : undefined;
    if (levels === 0 || tree === undefined && !trees.length) {
      if (given !== undefined || !applies([])) return;
      if (fill !== undefined) this.ports.answers.setGiven(key, { value: fill });
      else if (levels > 0) this._lacking.add(key);
      return;
    }
    if (own !== undefined && own.value === undefined && own.files === undefined) return;
    const laid = stated.map((entry) => ({ ...entry, ...placedValue(entry.key, entry.value, levels, elementLevels(context, member)), reached: 0 }));
    const settled = completed(tree, trees, levels, (at, held) => {
      if (!applies(at)) return held;
      let value = held;
      for (const entry of laid) {
        const said = entry.at(at);
        if (said === undefined || value !== undefined && canonicalJson(entry.read(value as JsonValue)) !== canonicalJson(entry.read(said))) formInvalid(entry.key, reasons.beside_elements);
        value = said;
        entry.reached += 1;
      }
      if (value !== undefined) return value;
      if (fill === undefined && need !== undefined && member[KEYS.kind] === valueKinds.fixed_values) this._lacking.add(key);
      return fill;
    });
    for (const entry of laid) {
      if (entry.reached < entry.places) formInvalid(entry.key, reasons.beside_elements);
      this.ports.answers.markUsed(entry.key);
    }
    if (settled === undefined || own?.files !== undefined) return;
    this.place(key, settled);
  }

  private heldBy(answer: Answer | undefined): Held {
    if (answer?.files !== undefined) return answer.files.map(() => true);
    return answer?.value === undefined ? undefined : held(answer.value, answer.absent ?? []);
  }
}
