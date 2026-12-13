import { KEYS, interleave, isArrayMember, type JsonObject, type JsonValue, type PersonDefault, type ValueMember } from "@spotultra/server-core";
import { defaultInputs, elementStep, partRefs, poolSteps, ref } from "./references.js";
import type { StepContext } from "./step-context.js";
import { bindings, roles, states } from "./codes.js";
import { planningConfig } from "./config.js";
import { checkStated, personQuestion } from "./input-forms.js";
import { baseInput } from "./input-facts.js";
import { atIndex, elementLevels, statedLeaves, within } from "./element-answers.js";
import { defaultFacts } from "./default-facts.js";
import { uncheckedInput } from "./bind-person.js";
import { listLabel } from "./identity-inputs.js";
import { formInvalid } from "./request.js";
import type { PlanGraph } from "./build-graph.js";
import type { PlanAnswers } from "./build-answers.js";
import type { PlanSets } from "./build-sets.js";
import type { PlanInputRegistry } from "./build-state.js";
import type { Answer, Binding, DefaultWhen, PlanInput, PlanningCorpus, SelectSpec } from "./types.js";

const { errors, refs, texts } = planningConfig;
const reasons = errors.reasons;
const unset: readonly string[] = [states.left_out, states.not_chosen];
const answered = { answered: true } as const;

type Position = readonly number[];

interface Fitting {
  readonly all: readonly Position[];
  readonly fits: (at: Position) => boolean;
  readonly when?: DefaultWhen;
}

interface Through {
  readonly value: JsonValue;
  readonly fits: (at: Position) => boolean;
  readonly pooled: boolean;
}

interface DefaultOutcome {
  readonly bound: boolean;
  readonly form?: JsonObject;
}

interface DefaultBindingsContext {
  readonly corpus: Pick<PlanningCorpus, "lookupEnabled">;
  readonly registry: Pick<PlanInputRegistry, "byRef" | "inputs" | "record">;
  readonly graph: Pick<PlanGraph, "defer" | "deferredSource">;
  readonly answers: Pick<PlanAnswers, "markUsed" | "peek">;
  readonly sets: Pick<PlanSets, "identitySources">;
}

function positions(value: JsonValue, levels: number, at: Position = []): Position[] {
  if (at.length === levels) return [at];
  return Array.isArray(value) ? value.flatMap((entry, index) => positions(entry, levels, [...at, index])) : [];
}

function nulls(value: JsonValue, at: Position = []): Position[] {
  if (value === null) return at.length ? [at] : [];
  return Array.isArray(value) ? value.flatMap((entry, index) => nulls(entry, [...at, index])) : [];
}

function skeleton(all: readonly Position[]): JsonValue {
  if (all.every((at) => !at.length)) return null;
  const size = Math.max(...all.map((at) => (at[0] ?? 0) + 1));
  return Array.from({ length: size }, (_, index) => skeleton(all.filter((at) => at[0] === index).map((at) => at.slice(1))));
}

function same(left: Position, right: Position): boolean {
  return left.length === right.length && within(left, right);
}

function counted(binding: Binding | undefined, levels: number): Position[] {
  switch (binding?.kind) {
    case bindings.value: case bindings.elements: case bindings.defaulted: return positions(binding.value, levels);
    case bindings.each: return levels === 1 ? binding.elements.map((_, index) => [index]) : [];
    default: return [];
  }
}

export class DefaultBindings {
  constructor(private readonly ports: DefaultBindingsContext) {}

  waits(member: ValueMember, given: Answer | undefined): boolean {
    return member[KEYS.default] !== undefined && (given === undefined || given.value !== undefined && nulls(given.value).length > 0);
  }

  async bind(context: StepContext, member: ValueMember, required: boolean): Promise<DefaultOutcome> {
    const rule = member[KEYS.default]!;
    const key = ref(context.key, member[KEYS.member]);
    const given = this.ports.answers.peek(key);
    const source = rule[KEYS.record][KEYS.source];
    if (!await this.ports.corpus.lookupEnabled(source[KEYS.operation])) {
      if (given !== undefined) formInvalid(key, interleave(reasons.default_off, [listLabel(source)]));
      return { bound: false };
    }
    const when = rule[KEYS.when];
    const sibling = when === undefined ? undefined : this.ports.registry.byRef.get(ref(context.key, when[KEYS.member]));
    if (when !== undefined && (sibling?.binding === undefined || sibling.state === states.unresolved)) {
      if (given !== undefined) formInvalid(key, interleave(reasons.default_pending, [ref(context.key, when[KEYS.member]), when[KEYS.resolved_by]]));
      return { bound: false, ...(sibling !== undefined && unset.includes(sibling.state) ? {} : { form: this.pendingForm(context, rule) }) };
    }
    const fitting = this.fitting(context, member, rule, sibling);
    const fits = fitting.all.filter(fitting.fits);
    const open = given?.value === undefined ? fitting.all : nulls(given.value);
    const filled = open.filter((at) => fits.some((position) => same(position, at)));
    if (given !== undefined && (!filled.length || filled.length < open.length)) formInvalid(key, interleave(reasons.default_elements, [JSON.stringify(fits)]));
    if (!filled.length) return { bound: false };
    if (filled.length < open.length) return { bound: false, form: this.elementsForm(context, rule, filled) };
    const stated = given?.value === undefined ? [] : statedLeaves(given.value, filled.map((at) => ({ at })));
    if (given?.value !== undefined) {
      this.ports.answers.markUsed(key);
      checkStated(context, member, key, given.value, stated, false);
    }
    const perElement = defaultInputs(rule[KEYS.record][KEYS.identity_from], rule[KEYS.parts]).some(isArrayMember);
    const lookups = filled.map((at) => ({ step: perElement ? elementStep(key, at) : key, at }));
    const task = { serves: key, consumer: context.key, depth: context.depth, kind: member[KEYS.kind], source, role: roles.lookup };
    if (perElement) for (const lookup of lookups) this.ports.graph.defer({ ...task, ref: lookup.step, at: lookup.at });
    else this.ports.graph.defer({ ...task, ref: key });
    const binding: Binding = { kind: bindings.defaulted, value: given?.value ?? skeleton(fitting.all), lookups, identity_from: ref(context.key, rule[KEYS.record][KEYS.identity_from]), parts: partRefs(context.key, rule[KEYS.parts]), separator: rule[KEYS.separator], ...(fitting.when === undefined ? {} : { when: fitting.when }) };
    this.ports.registry.record(baseInput(context, member, required, states.defaulted, { binding, fallback: personQuestion(context, member), ...(given === undefined ? {} : answered), ...(stated.length ? uncheckedInput(member, {}) : {}) }));
    return { bound: true };
  }

  private fitting(context: StepContext, member: ValueMember, rule: PersonDefault, sibling: PlanInput | undefined): Fitting {
    const levels = elementLevels(context, member);
    const when = rule[KEYS.when];
    if (when === undefined) return { all: this.elementPositions(context, member, levels), fits: () => true };
    const through = this.through(sibling!, when[KEYS.resolved_by]);
    const checked = through.pooled ? { when: { ref: sibling!.ref, resolved_by: when[KEYS.resolved_by] } } : {};
    const own = context.loaded.document[KEYS.members].find((entry) => entry[KEYS.member] === when[KEYS.member]);
    if (own === undefined || elementLevels(context, own) >= levels) return { all: positions(through.value, levels), fits: through.fits, ...checked };
    const everywhere = through.fits([]);
    return { all: this.elementPositions(context, member, levels), fits: () => everywhere, ...checked };
  }

  private through(sibling: PlanInput, resolvedBy: string): Through {
    const binding = sibling.binding;
    const resolved = (spec: SelectSpec): boolean => poolSteps(spec).some((step) => this.ports.graph.deferredSource(step)?.[KEYS.operation] === resolvedBy);
    const pooled = (specs: readonly SelectSpec[]): boolean => specs.some((spec) => spec.pool !== undefined);
    switch (binding?.kind) {
      case bindings.select: return { value: null, fits: () => resolved(binding), pooled: pooled([binding]) };
      case bindings.set: return { value: null, fits: () => this.ports.sets.identitySources.get(sibling.ref)?.[KEYS.operation] === resolvedBy, pooled: false };
      case bindings.elements: return {
        value: binding.value,
        fits: (at) => {
          const under = binding.lookups.filter((lookup) => within(lookup.at, at));
          const stated = statedLeaves(atIndex(binding.value, at) ?? null, under.map((lookup) => ({ at: lookup.at.slice(at.length) })));
          return under.length > 0 && !stated.length && under.every(resolved);
        },
        pooled: pooled(binding.lookups),
      };
      default: return { value: null, fits: () => false, pooled: false };
    }
  }

  private elementPositions(context: StepContext, member: ValueMember, levels: number): Position[] {
    if (!levels) return [[]];
    const name = member[KEYS.member];
    if (!isArrayMember(name)) return [];
    const row = name.slice(0, name.lastIndexOf(refs.array_marker) + refs.array_marker.length);
    for (const input of this.ports.registry.inputs) {
      if (input.step !== context.key || input.member === name || !input.member.startsWith(row)) continue;
      const found = counted(input.binding, levels);
      if (found.length) return found;
    }
    return [];
  }

  private facts(context: StepContext, rule: PersonDefault): JsonObject {
    const record = rule[KEYS.record];
    return defaultFacts(record[KEYS.source], ref(context.key, record[KEYS.identity_from]), partRefs(context.key, rule[KEYS.parts]), rule[KEYS.separator]);
  }

  private pendingForm(context: StepContext, rule: PersonDefault): JsonObject {
    const when = rule[KEYS.when]!;
    return { [refs.replies.says]: interleave(texts.default_pending_says, [ref(context.key, when[KEYS.member]), when[KEYS.resolved_by]]), ...this.facts(context, rule) };
  }

  private elementsForm(context: StepContext, rule: PersonDefault, filled: readonly Position[]): JsonObject {
    return { [refs.replies.says]: texts.default_elements_says, [refs.replies.elements]: filled.map((at) => [...at]), ...this.facts(context, rule) };
  }
}
