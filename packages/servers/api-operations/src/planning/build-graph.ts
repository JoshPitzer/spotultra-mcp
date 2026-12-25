import { ref, type StepContext } from "./step-context.js";
import { KEYS, interleave, isChildList, isIdentitySource, isUnder, type IdentitySource, type ListEntry } from "@spotultra/server-core";
import { bindings, effects, readerKinds, roles, states } from "./codes.js";
import { isComposed } from "./input-facts.js";
import { planningConfig } from "./config.js";
import type { FollowUp, PlanKin, PlanningCorpus, OwnList, PlanRequest, PlanStep, SelectSpec, UnlistedProbe } from "./types.js";
import { conditionLeaves } from "./where.js";
import type { PlanCatalog } from "./build-catalog.js";
import type { PlanAnswers } from "./build-answers.js";
import { PlanInputRegistry, PlanFeedback } from "./build-state.js";
import { resourceSteps } from "./condition-facts.js";
import type { StepView, MutableStep, Deferred } from "./build-types.js";
import { resolveSupplierBindings } from "./supplier-bindings.js";
import { defaultWaits, fillSteps, inputParts, poolSteps, stepSpec } from "./references.js";

const { texts } = planningConfig;

export class PlanGraph {
  private readonly _steps = new Map<string, MutableStep>();
  private readonly _deferred: Deferred[] = [];
  private readonly _goalSteps: string[] = [];
  private readonly _unfiltered = new Map<string, string[]>();
  private readonly _goalContexts: StepContext[] = [];
  private _plannedContexts: readonly StepContext[] = [];

  get steps(): ReadonlyMap<string, StepView> { return this._steps; }
  get goalSteps(): readonly string[] { return this._goalSteps; }

  constructor(private readonly corpus: Pick<PlanningCorpus, "kin" | "operation" | "readers" | "results">, private readonly request: Pick<PlanRequest, "goal">, private readonly catalog: Pick<PlanCatalog, "loaded">, private readonly registry: Pick<PlanInputRegistry, "byRef" | "inputs">, private readonly answers: Pick<PlanAnswers, "given">, private readonly feedback: Pick<PlanFeedback, "block">) {}

  defer(task: Deferred): void { this._deferred.push(task); }
  hasDeferred(): boolean { return this._deferred.length > 0; }
  takeDeferred(): Deferred { return this._deferred.shift()!; }
  setContexts(contexts: readonly StepContext[]): void { this._plannedContexts = contexts; }
  recordGoalContext(context: StepContext): void { this._goalContexts.push(context); }
  unfilter(anchor: string, input: string): void { this._unfiltered.set(anchor, [...this._unfiltered.get(anchor) ?? [], input]); }
  addGoal(context: StepContext, previous: string | undefined): void {
    this._steps.set(context.key, { key: context.key, operation: context.operation.id, name: context.operation.name, effect: context.operation.effect, role: roles.goal, after: new Set(previous === undefined ? [] : [previous]) });
    this._goalSteps.push(context.key);
  }
  addOwn(key: string, own: OwnList): void {
    const step = this._steps.get(key)!;
    step.own = [...step.own ?? [], own];
  }
  repeat(key: string, ref: string): void { this._steps.get(key)!.repeat = ref; }

  earlierGoals(context: StepContext): readonly string[] {
    return context.goalIndex === undefined ? [] : this._goalSteps.slice(0, context.goalIndex);
  }

  earlierProducer(context: StepContext, operations: readonly string[]): string[] {
    if (context.goalIndex === undefined) return [];
    return this._goalSteps.slice(0, context.goalIndex).filter((key) => operations.includes(this._steps.get(key)!.operation));
  }

  private heldBy(context: StepContext, source: IdentitySource): { readonly step: string; readonly entry: NonNullable<IdentitySource["held_by"]>[number]; readonly heldContext: NonNullable<NonNullable<IdentitySource["held_by"]>[number]["context"]> }[] {
    return (source[KEYS.held_by] ?? []).flatMap((entry) => {
      const producers = this.earlierProducer(context, [entry[KEYS.operation]]);
      const heldContext = entry[KEYS.context] ?? [];
      if (producers.length !== 1 || !heldContext.length) return [];
      const step = producers[0]!;
      if (this._steps.get(step)!.effect !== effects.read || this.registry.inputs.some((input) => input.step === step && input.binding?.kind === bindings.hand_over && input.binding.state !== undefined)) return [];
      const shared = heldContext.every((binding) => {
        const producer = this.registry.byRef.get(ref(step, binding[KEYS.from_producer]))?.binding;
        return this.answers.given[ref(context.key, binding[KEYS.input])]?.same_as === ref(step, binding[KEYS.from_producer]) && producer?.kind === bindings.set;
      });
      return shared ? [{ step, entry, heldContext }] : [];
    });
  }

  deferredSource(key: string): IdentitySource | undefined {
    const source = this._steps.get(key)?.source ?? this._deferred.find((task) => task.ref === key)?.source;
    return source === undefined || isChildList(source) ? undefined : source;
  }

  holds(context: StepContext, source: IdentitySource): boolean {
    return this.heldBy(context, source).length > 0;
  }

  async holder(context: StepContext, source: IdentitySource): Promise<{ readonly step: string; readonly source: IdentitySource; readonly list: ListEntry } | undefined> {
    for (const { step, entry, heldContext } of this.heldBy(context, source)) {
      const found = await this.catalog.loaded(entry[KEYS.operation]);
      if (typeof found === "string") continue;
      const lists = found.loaded.document[KEYS.lists] ?? [];
      const list = lists.length === 1 && lists[0]![KEYS.records] === entry[KEYS.records] ? lists[0] : undefined;
      if (list === undefined) continue;
      const held: IdentitySource = {
        [KEYS.operation]: entry[KEYS.operation], [KEYS.collection]: found.operation.path, [KEYS.scope]: list[KEYS.scope], [KEYS.records]: entry[KEYS.records], [KEYS.identity]: entry[KEYS.identity],
        [KEYS.name]: entry[KEYS.name] ?? null, [KEYS.match_on]: list[KEYS.match_on] ?? [], [KEYS.paging]: list[KEYS.paging],
        [KEYS.context]: heldContext.map((binding) => ({ [KEYS.input]: binding[KEYS.from_producer], [KEYS.from]: binding[KEYS.input] })),
      };
      return { step, source: held, list };
    }
    return undefined;
  }

  feedsContent(context: StepContext): boolean {
    if (context.goalIndex === undefined || context.operation.effect !== effects.read) return false;
    return this._plannedContexts.some((later) => (later.goalIndex ?? 0) > context.goalIndex! && (later.loaded.document[KEYS.content] ?? []).some((entry) => entry[KEYS.handed_over_by].some((handOver) => handOver[KEYS.operation] === context.operation.id)));
  }

  contentReads(key: string): string {
    const context = this._plannedContexts.find((candidate) => candidate.key === key);
    const reads = [...new Set((context?.loaded.document[KEYS.content] ?? []).flatMap((entry) => entry[KEYS.handed_over_by].map((handOver) => handOver[KEYS.operation])))];
    if (!reads.length) return "";
    return interleave(texts.content_source_hint, [reads.map((id) => interleave(texts.list_label, [this.corpus.operation(id)?.name ?? id, id])).join(texts.list_separator)]);
  }

  async supplier(task: Deferred, matches: ReadonlyMap<string, SelectSpec>, token: boolean): Promise<StepContext | undefined> {
    if (this._steps.has(task.ref)) return;
    const found = await this.catalog.loaded(task.source[KEYS.operation]);
    if (typeof found === "string") {
      this.feedback.block(task.ref, task.kind, interleave(texts.blocked_source, [task.source[KEYS.operation], found]));
      return;
    }
    const list = found.loaded.document[KEYS.lists]?.find((entry) => entry[KEYS.records] === task.source[KEYS.records]);
    this._steps.set(task.ref, {
      key: task.ref, operation: found.operation.id, name: found.operation.name, effect: found.operation.effect, role: task.role, serves: task.serves ?? task.ref,
      ...(isChildList(task.source) ? {} : { source: task.source }), ...(list === undefined ? {} : { list }), ...(task.held === undefined ? {} : { held: task.held }), ...(task.at === undefined ? {} : { at: task.at }), after: new Set(task.held === undefined ? [] : [task.held]),
    });
    await this.attachKin(task.ref, found.operation.id, task.source[KEYS.records]);
    const probes = await this.unlisted(task);
    if (probes !== undefined) this._steps.get(task.ref)!.if_unlisted = probes;
    const { bound, blocked } = resolveSupplierBindings(task, this.registry.byRef, this._unfiltered.get(task.ref), matches);
    for (const entry of token ? [] : blocked) this.feedback.block(entry.ref, entry.reason, entry.detail);
    const context: StepContext = { key: task.ref, operation: found.operation, loaded: found.loaded, form: found.form, bound, consumer: task.ref, depth: task.depth + 1 };
    return context;
  }

  private async unlisted(task: Deferred): Promise<UnlistedProbe[] | undefined> {
    const binding = this.registry.byRef.get(task.serves ?? task.ref)?.binding;
    const ids = binding?.kind === bindings.each ? binding.elements.map((element) => element.id) : [stepSpec(binding, task.ref)?.id];
    if (!ids.some((id) => id !== undefined)) return undefined;
    const readers = this.corpus.readers(task.source);
    const goals = new Set(this._goalSteps.map((key) => this._steps.get(key)!.operation));
    const lists = readers.filter((reader) => reader.kind === readerKinds.list);
    const chosen = [readers.find((reader) => reader.kind === readerKinds.record), lists.find((reader) => goals.has(reader.operation)) ?? lists[0]];
    const probes: UnlistedProbe[] = [];
    for (const reader of chosen) {
      if (reader === undefined) continue;
      const found = await this.catalog.loaded(reader.operation);
      if (typeof found !== "string") probes.push({ ...reader, name: found.operation.name });
    }
    return probes;
  }

  async attachKin(stepKey: string, operation: string, records: string): Promise<void> {
    const entries: PlanKin[] = [];
    for (const read of this.corpus.kin.reads(operation, records)) {
      if (read.unavailable !== undefined) {
        entries.push({ group: read.group, resource: read[KEYS.resource], operation: read[KEYS.with][KEYS.operation], name: this.corpus.operation(read[KEYS.with][KEYS.operation])?.name ?? "", list: read[KEYS.with][KEYS.records], writes: [], unavailable: read.unavailable });
        continue;
      }
      const found = await this.catalog.loaded(read[KEYS.with][KEYS.operation]);
      if (typeof found === "string") continue;
      const also: string[] = [];
      for (const input of read[KEYS.inputs] ?? []) {
        if (input[KEYS.and_own_source] !== true) continue;
        const source = found.loaded.document[KEYS.members].find((member) => member[KEYS.member] === input[KEYS.input])?.[KEYS.source];
        if (!isIdentitySource(source)) continue;
        if (typeof await this.catalog.loaded(source[KEYS.operation]) !== "string") also.push(source[KEYS.operation]);
      }
      entries.push({ group: read.group, resource: read[KEYS.resource], operation: read[KEYS.with][KEYS.operation], name: found.operation.name, list: read[KEYS.with][KEYS.records], ...(also.length ? { also_reads: also } : {}), writes: (read[KEYS.writes] ?? []).map((write) => write[KEYS.operation]) });
    }
    if (!entries.length) return;
    const step = this._steps.get(stepKey)!;
    step.in_kind = [...step.in_kind ?? [], ...entries];
  }

  followUps(): FollowUp[] {
    const goals = new Set(this.request.goal.operations);
    const found: FollowUp[] = [];
    for (const key of this._goalSteps) {
      const operation = this._steps.get(key)!.operation;
      for (const result of this.corpus.results(operation)) {
        if (goals.has(result.result_operation) || found.some((entry) => entry.step === key && entry.result_operation === result.result_operation)) continue;
        found.push({ step: key, operation, ...result });
      }
    }
    return found;
  }

  private producers(key: string, seen = new Set<string>()): readonly string[] {
    if (seen.has(key)) return [];
    seen.add(key);
    const binding = this.registry.byRef.get(key)?.binding;
    if (binding === undefined) return this._steps.has(key) ? [key] : [];
    switch (binding.kind) {
      case bindings.select: return poolSteps(binding);
      case bindings.set: case bindings.hand_over: case bindings.searched: return [binding.step];
      case bindings.each: return [key];
      case bindings.file: case bindings.files: return fillSteps(binding);
      case bindings.elements: return binding.lookups.flatMap(poolSteps);
      case bindings.joined: return binding.parts.flatMap((part) => this.producers(part, seen));
      case bindings.defaulted: return [...binding.lookups.map((lookup) => lookup.step), ...inputParts(binding.parts).flatMap((part) => this.producers(part, seen))];
      case bindings.same_as: case bindings.context: return this.producers(binding.ref, seen);
      case bindings.same_record: return this.producers(binding.anchor, seen);
      default: return [];
    }
  }

  ordered(matches: ReadonlyMap<string, SelectSpec>): PlanStep[] {
    for (const input of this.registry.inputs) {
      const step = this._steps.get(input.step);
      if (step === undefined || input.binding === undefined) continue;
      for (const producer of this.producers(input.ref)) if (producer !== step.key && this._steps.has(producer)) step.after.add(producer);
      if (input.binding.kind !== bindings.set) continue;
      for (const condition of conditionLeaves(input.binding.where)) {
        for (const step of resourceSteps(condition)) if (this._steps.has(step)) this._steps.get(input.binding.step)?.after.add(step);
        if (condition.child !== undefined && this._steps.has(input.binding.step)) this._steps.get(condition.child.step)?.after.add(input.binding.step);
      }
    }
    for (const step of this._steps.values()) {
      const served = step.serves === undefined ? undefined : this.registry.byRef.get(step.serves);
      for (const match of step.source?.[KEYS.match] ?? []) {
        for (const producer of served === undefined ? [] : this.producers(ref(served.step, match[KEYS.equals]))) if (producer !== step.key) step.after.add(producer);
      }
      const binding = served?.binding;
      const used = binding?.kind === bindings.defaulted ? defaultWaits(binding) : [];
      for (const producer of used.flatMap((key) => this.producers(key))) if (producer !== step.key) step.after.add(producer);
    }
    const result: PlanStep[] = [];
    const placed = new Set<string>();
    const visiting = new Set<string>();
    const visit = (step: MutableStep): void => {
      if (placed.has(step.key) || visiting.has(step.key)) return;
      visiting.add(step.key);
      for (const before of step.after) { const other = this._steps.get(before); if (other !== undefined) visit(other); }
      visiting.delete(step.key);
      placed.add(step.key);
      const match = matches.get(step.key);
      result.push(Object.freeze({ ...step, after: Object.freeze([...step.after]), ...(match === undefined ? {} : { condition_match: match }) }));
    };
    for (const step of this._steps.values()) visit(step);
    return result;
  }

  withoutContent(): string[] {
    const found: string[] = [];
    for (const context of this._goalContexts) {
      if (context.operation.effect !== effects.write) continue;
      for (const entry of context.loaded.document[KEYS.content] ?? []) {
        const key = ref(context.key, entry[KEYS.input]);
        const under = this.registry.inputs.filter((input) => input.step === context.key && isUnder(input.member, entry[KEYS.input]));
        if (this.registry.byRef.get(key)?.binding !== undefined || !under.length || under.some((input) => input.state !== states.left_out && !isComposed(input))) continue;
        found.push(key);
      }
    }
    return found;
  }
}
