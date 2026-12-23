import { ref } from "./step-context.js";
import { defaultWaits, fillSteps, inputParts, poolFor } from "./references.js";
import { KEYS, canonicalJson, interleave, isObject, sourcesConfig, type IdentitySource, type JsonValue } from "@spotultra/server-core";
import { bindings, roles, states, valueKinds } from "./codes.js";
import { planningConfig } from "./config.js";
import { formInvalid } from "./request.js";
import type { PlanInput, PlanStep, SetRelation } from "./types.js";
import type { PlanForms } from "./build-forms.js";
import type { PlanAnswers } from "./build-answers.js";
import type { PlanGraph } from "./build-graph.js";
import { PlanInputRegistry, PlanFeedback } from "./build-state.js";
import { levelsOf } from "./build-facts.js";
import type { PlannedSet } from "./build-types.js";

const { errors, refs, texts } = planningConfig;
const reasons = errors.reasons;

export class PlanSets {
  private readonly _selected: PlannedSet[] = [];
  private readonly _groups: PlannedSet[][] = [];
  private readonly _once: string[] = [];
  private readonly _relations = new Map<string, SetRelation>();
  private readonly _collections = new Map<string, string[]>();
  private readonly _listInputs = new Set<string>();
  private readonly _identitySources = new Map<string, IdentitySource>();

  get selected(): readonly PlannedSet[] { return this._selected; }
  get groups(): readonly (readonly PlannedSet[])[] { return this._groups; }
  get once(): readonly string[] { return this._once; }
  get relations(): ReadonlyMap<string, SetRelation> { return this._relations; }
  get collections(): ReadonlyMap<string, readonly string[]> { return this._collections; }
  get identitySources(): ReadonlyMap<string, IdentitySource> { return this._identitySources; }

  constructor(private readonly graph: Pick<PlanGraph, "contentReads" | "goalSteps" | "repeat" | "steps">, private readonly registry: Pick<PlanInputRegistry, "byRef" | "inputs" | "replace">, private readonly answers: Pick<PlanAnswers, "answer">, private readonly forms: Pick<PlanForms, "relationshipQuestion">, private readonly feedback: Pick<PlanFeedback, "ask" | "block" | "questions" | "replaceAt">) {}

  registerIdentity(key: string, source: IdentitySource): void { this._identitySources.set(key, source); }
  registerListInput(key: string): void { this._listInputs.add(key); }
  holdsList(key: string): boolean { return this._listInputs.has(key); }
  select(set: PlannedSet): void { this._selected.push(set); }

  compatible(left: IdentitySource | undefined, right: IdentitySource | undefined): boolean {
    if (left === undefined || right === undefined) return false;
    const inputs = (source: IdentitySource): string => (source[KEYS.context] ?? []).map((binding) => binding[KEYS.input]).sort().join(texts.list_separator);
    return left[KEYS.operation] === right[KEYS.operation] && left[KEYS.records] === right[KEYS.records] && left[KEYS.scope] === right[KEYS.scope] && inputs(left) === inputs(right);
  }

  sameAsCandidates(key: string, source: IdentitySource): string[] {
    return this.registry.inputs.filter((input) => input.kind === valueKinds.identity && input.ref !== key && input.state !== states.left_out && input.state !== states.not_chosen && this.compatible(source, this._identitySources.get(input.ref))).map((input) => input.ref);
  }

  resolveSameAs(key: string, seen = new Set<string>()): string {
    const input = this.registry.byRef.get(key);
    if (input?.binding?.kind !== bindings.same_as || seen.has(key)) return key;
    seen.add(key);
    return this.resolveSameAs(input.binding.ref, seen);
  }

  private inputSets(input: PlanInput | undefined, seen = new Set<string>()): PlannedSet[] {
    if (input === undefined || seen.has(input.ref)) return [];
    seen.add(input.ref);
    const own = this._selected.find((set) => set.ref === input.ref);
    if (own !== undefined) return [own];
    const binding = input.binding;
    switch (binding?.kind) {
      case bindings.context: case bindings.same_as: return this.inputSets(this.registry.byRef.get(binding.ref), seen);
      case bindings.same_record: return this.inputSets(this.registry.byRef.get(binding.anchor), seen);
      case bindings.from_record: return this.inputSets(this.registry.byRef.get(binding.set), seen);
      case bindings.hand_over: return [...this.groupOf(binding.step)];
      case bindings.file: case bindings.files: return fillSteps(binding).flatMap((step) => [...this.groupOf(step)]);
      case bindings.select: case bindings.each:
        return this.registry.inputs.filter((entry) => entry.step === input.ref).flatMap((entry) => this.inputSets(entry, seen));
      case bindings.joined: return binding.parts.flatMap((part) => this.inputSets(this.registry.byRef.get(part), seen));
      case bindings.elements: case bindings.defaulted: {
        const steps = new Set(binding.lookups.map((lookup) => lookup.step));
        const parts = binding.kind === bindings.defaulted ? inputParts(binding.parts).flatMap((part) => this.inputSets(this.registry.byRef.get(part), seen)) : [];
        return [...this.registry.inputs.filter((entry) => steps.has(entry.step)).flatMap((entry) => this.inputSets(entry, seen)), ...parts];
      }
      default: return [];
    }
  }

  private pairing(step: string, parent: PlannedSet, child: PlannedSet): SetRelation | undefined {
    const key = ref(step, refs.relationship_marker, parent.ref, child.ref);
    const answer = this.answers.answer(key);
    if (answer === undefined) {
      this.feedback.ask(this.forms.relationshipQuestion(key, parent, child));
      return undefined;
    }
    if (answer.value === refs.all_combinations) return { parent: parent.ref, child: child.ref };
    if (!Array.isArray(answer.value) || !answer.value.length) formInvalid(key, reasons.relationship_answer);
    const pairs = answer.value.map((pair) => {
      if (!isObject(pair) || Object.keys(pair).some((key) => !refs.relationship_fields.includes(key)) || typeof pair.parent !== "string" || !pair.parent.trim()
          || typeof pair.child !== "string" || !pair.child.trim()) formInvalid(key, reasons.relationship_answer);
      return { parent: pair.parent, child: pair.child };
    });
    return { parent: parent.ref, child: child.ref, pairs };
  }

  private nativeOwners(set: PlannedSet, found = new Set<PlannedSet>()): Set<PlannedSet> {
    for (const input of this.registry.inputs) {
      if (input.step !== (set.source_ref ?? set.ref)) continue;
      for (const owner of this.inputSets(input)) {
        if (found.has(owner)) continue;
        found.add(owner);
        this.nativeOwners(owner, found);
      }
    }
    return found;
  }

  private scopeChain(step: string, targets: readonly PlannedSet[]): PlannedSet[] {
    const parents = new Map<PlannedSet, Set<PlannedSet>>();
    const visit = (set: PlannedSet): void => {
      if (parents.has(set)) return;
      const previous = this._groups.find((group) => group.at(-1)?.ref === (set.source_ref ?? set.ref));
      const inputs = this.registry.inputs.filter((input) => input.step === (set.source_ref ?? set.ref));
      const dependencies = new Set(previous?.slice(0, -1) ?? inputs.flatMap((input) => this.inputSets(input)));
      parents.set(set, dependencies);
      for (const parent of dependencies) visit(parent);
    };
    const reused = new Set(targets.flatMap((set) => set.source_ref === undefined ? [] : [set.source_ref]));
    for (const set of targets) if (!reused.has(set.ref)) visit(set);
    const chain: PlannedSet[] = [];
    const done = new Set<PlannedSet>();
    while (done.size !== parents.size) {
      const ready = [...parents].filter(([set, needs]) => !done.has(set) && [...needs].every((parent) => done.has(parent)));
      const entry = ready.find(([set]) => !set.fills) ?? ready[0];
      if (entry === undefined) formInvalid(step, texts.selection_dependency_cycle);
      const [selection, needs] = entry;
      const outer = chain.at(-1);
      const seenAt = this._groups.find((group) => group.some((set) => set.ref === selection.ref));
      const prior = seenAt?.slice(0, seenAt.findIndex((set) => set.ref === selection.ref));
      const differentOwners = prior !== undefined && (prior.length !== chain.length || prior.some((set, i) => set.ref !== chain[i]?.ref));
      const next = differentOwners
        ? { ...selection, ref: ref(step, refs.relationship_marker, selection.ref), source_ref: selection.source_ref ?? selection.ref, step }
        : selection;
      if (outer && ![...needs].some((set) => set.ref === outer.ref || set.ref === outer.source_ref)) {
        const existing = this._relations.get(next.ref);
        if (!existing || existing.parent !== outer.ref) {
          const relationship = this.pairing(step, outer, selection);
          if (relationship) {
            const native = this.nativeOwners(selection);
            const ancestors = chain.filter((candidate) => [...native].some((set) => set.ref === candidate.ref || set.ref === candidate.source_ref)).map((set) => set.ref);
            this._relations.set(next.ref, { ...relationship, child: next.ref, ...(ancestors.length ? { ancestors } : {}) });
          }
        }
      }
      chain.push(next);
      done.add(selection);
    }
    return chain;
  }

  groupOf(step: string): readonly PlannedSet[] {
    const repeat = this.graph.steps.get(step)?.repeat;
    return this._groups.find((group) => group.at(-1)?.ref === repeat) ?? [];
  }

  private requestCollections(step: string, targets: readonly PlannedSet[]): PlannedSet[] {
    const lists = [...new Set(targets)].filter((set) => set.step === step && set.fills);
    if (lists.length <= 1) return [];
    const containers = new Set(lists.map((set) => this.registry.byRef.get(set.ref)!.member.split(refs.array_marker)[0]));
    if (containers.size !== lists.length) return [];
    const parentsOf = (set: PlannedSet) => this.registry.inputs
      .filter((input) => input.step === (set.source_ref ?? set.ref))
      .flatMap((input) => this.inputSets(input).map((parent) => parent.ref));
    const ownership = canonicalJson([...new Set(parentsOf(lists[0]!))].sort());
    return lists.every((set) => canonicalJson([...new Set(parentsOf(set))].sort()) === ownership) ? lists : [];
  }

  finishSet(): void {
    if (!this._selected.length) return;
    for (const key of this.graph.goalSteps) {
      const inputs = this.registry.inputs.filter((input) => input.step === key);
      for (const input of inputs) {
        const binding = input.binding;
        if (binding?.kind !== bindings.same_as) continue;
        const source = this._selected.find((set) => set.ref === binding.ref) ?? this._selected.find((set) => set.ref === this.resolveSameAs(binding.ref));
        const fills = this._listInputs.has(input.ref);
        if (source && (fills || source.fills !== fills)) {
          this._selected.push({ ...source, ref: input.ref, source_ref: source.ref, step: key, fills });
        }
      }
      const targets = inputs.flatMap((input) => this.inputSets(input));
      const lists = this.requestCollections(key, targets);
      const chain = this.scopeChain(key, targets.filter((target) => !lists.slice(1).includes(target)));
      if (lists.length) this._collections.set(chain.at(-1)!.ref, lists.map((set) => set.ref));
      const leaf = chain.at(-1);
      if (!leaf) {
        this._once.push(key);
        const guidance = this.graph.contentReads(key);
        if (guidance && this._groups.length) {
          for (const [index, question] of this.feedback.questions.entries()) {
            if (this.registry.byRef.get(question.ref)?.step === key) this.feedback.replaceAt(index, { ...question, why: question.why + guidance, note: (question.note ?? "") + guidance });
          }
        }
        continue;
      }
      this.graph.repeat(key, leaf.ref);
      if (!this._groups.some((group) => group.at(-1)?.ref === leaf.ref)) this._groups.push(chain);
    }
    const used = new Set(this._groups.flatMap((group) => group.flatMap((set) => [set.ref, set.source_ref ?? set.ref, ...(this._collections.get(set.ref) ?? [])])));
    for (const selection of this._selected) {
      if (!used.has(selection.ref)) this.feedback.block(selection.ref, states.set, texts.selection_consumer_missing);
    }
    for (const step of this.graph.steps.values()) {
      if (step.role !== roles.lookup) continue;
      const filling = step.serves === undefined ? undefined : this.registry.byRef.get(step.serves)?.binding;
      const pool = poolFor(filling, step.key);
      const own = this.registry.inputs.filter((input) => pool.includes(input.step)).flatMap((input) => this.inputSets(input));
      const used = filling?.kind === bindings.defaulted ? defaultWaits(filling).flatMap((key) => this.inputSets(this.registry.byRef.get(key))) : [];
      const targets = [...own, ...used];
      const served = step.serves === undefined ? undefined : this.registry.byRef.get(step.serves)?.step;
      const chain = served === undefined ? [] : this.groupOf(served);
      const scope = chain.findLast((candidate) => targets.some((target) => target.ref === candidate.ref || target.ref === candidate.source_ref));
      if (!scope) continue;
      this.graph.repeat(step.key, scope.ref);
      const input = this.registry.byRef.get(step.serves!);
      if (input?.binding?.kind !== bindings.select || !this._listInputs.has(input.ref)) continue;
      const end = input.member.lastIndexOf(refs.array_marker);
      if (end < 0) continue;
      const row = input.member.slice(0, end + refs.array_marker.length);
      if (!this.registry.inputs.some((other) => other.step === input.step && other.member.startsWith(row) && this.arrayDepth(other) > 0)) {
        this.registry.replace({ ...input, binding: { kind: bindings.each, elements: [input.binding] } });
      }
    }
  }

  throughSet(input: PlanInput | undefined, seen = new Set<string>()): boolean {
    const binding = input?.binding;
    if (input === undefined || binding === undefined || seen.has(input.ref)) return false;
    seen.add(input.ref);
    switch (binding.kind) {
      case bindings.set: case bindings.from_record: case bindings.record_member: return true;
      case bindings.same_as: case bindings.context: return this.throughSet(this.registry.byRef.get(binding.ref), seen);
      case bindings.same_record: return this.throughSet(this.registry.byRef.get(binding.anchor), seen);
      default: return false;
    }
  }

  duringRun(step: PlanStep, waited: readonly string[], goals: ReadonlySet<string>): boolean {
    const goal = this.servedGoal(step, goals);
    return goal !== undefined && waited.every((key) => !this._selected.length || this._once.includes(key) || this.groupOf(goal).some((set) => set.ref === this.graph.steps.get(key)?.repeat));
  }

  private servedGoal(step: Pick<PlanStep, "role" | "serves"> | undefined, goals: ReadonlySet<string>): string | undefined {
    const served = step?.role === roles.lookup && step.serves !== undefined ? this.registry.byRef.get(step.serves)?.step : undefined;
    return served === undefined || goals.has(served) ? served : this.servedGoal(this.graph.steps.get(served), goals);
  }

  private arrayDepth(input: PlanInput, seen = new Set<string>()): number {
    const binding = input.binding;
    if (binding === undefined || seen.has(input.ref)) return 0;
    seen.add(input.ref);
    const selection = this._selected.find((set) => set.ref === input.ref);
    if (selection) return selection.fills ? 1 : 0;
    switch (binding.kind) {
      case bindings.each: return 1;
      case bindings.value: case bindings.elements: case bindings.defaulted: { let depth = 0; for (let value: JsonValue | undefined = binding.value; Array.isArray(value); value = value[0]) depth += 1; return depth; }
      case bindings.same_record: case bindings.same_as: {
        const anchor = this.registry.byRef.get(binding.kind === bindings.same_record ? binding.anchor : binding.ref);
        const own = binding.kind === bindings.same_record ? levelsOf(binding.record_member, sourcesConfig.addresses.array_marker) - levelsOf(this._identitySources.get(binding.anchor)?.[KEYS.records] ?? "", sourcesConfig.addresses.array_marker) : 0;
        return Math.max(own, 0) + (anchor === undefined ? 0 : this.arrayDepth(anchor, seen));
      }
      default: return 0;
    }
  }

  unplaceable(goals: ReadonlySet<string>): void {
    const marker = sourcesConfig.addresses.array_marker;
    for (const input of this.registry.inputs) {
      if (!goals.has(input.step) || input.binding === undefined || input.state === states.fixed) continue;
      const levels: string[] = [];
      for (let at = input.member.indexOf(marker); at >= 0; at = input.member.indexOf(marker, at + marker.length)) levels.push(input.member.slice(0, at + marker.length));
      if (!levels.length) continue;
      const depth = this.arrayDepth(input);
      const unfilled = levels.find((list, level) => level >= depth && !this.registry.inputs.some((other) => other.step === input.step && other !== input && other.member.startsWith(list) && this.arrayDepth(other) > level && levelsOf(other.member, marker) > level));
      if (unfilled !== undefined) this.feedback.block(input.ref, input.kind, interleave(texts.blocked_unplaceable, [unfilled]));
    }
  }
}
