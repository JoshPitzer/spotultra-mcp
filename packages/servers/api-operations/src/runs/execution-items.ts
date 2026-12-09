import type { RunProgressState, RunCapability } from "./state.js";
import { jointCollectionItems } from "./joint-collections.js";
import { canonicalJson, KEYS, catalogConfig, executionConfig, interleave, shared } from "@spotultra/server-core";
import { appliesToItem, sourceRef, recordOrigin, runsOnce, planStep } from "./run-facts.js";
import { RunStop } from "./run-errors.js";
import { bindings, readPrerequisites, type Plan, type PlanSet, type PlanInput } from "../planning/execution-contract.js";
import { runsConfig } from "./config.js";
import type { OuterRecord, RunItem, Selection, Withheld } from "./types.js";
import type { RunnerDependencies } from "./runner-types.js";
import { chosen } from "./tokens.js";
import { inventoryFileSelection } from "./file-inventory.js";
import type { RunCatalog } from "./execution-catalog.js";
import type { RunInputs } from "./execution-inputs.js";
import type { RunSelection } from "./execution-selection.js";
import { executionInput, executionHeld, executionGoals, executionFailedRecord, executionScopes } from "./execution-facts.js";
import { executionWorkBudget } from "./execution-interruption.js";

const { codes, limits, members, texts } = runsConfig;

const stops = codes.stop_reasons;
const invoked = executionConfig.invoke.statuses;
const effects = catalogConfig.effects;

export class RunItems {
  private readonly fileItems = new Map<string, readonly RunItem[]>();

  constructor(private readonly deps: Pick<RunnerDependencies, "invoker">, private readonly run: RunCapability<never>, private readonly progress: Pick<RunProgressState, "beginScope" | "appendScope" | "withheld">, private readonly signal: AbortSignal, private readonly catalog: RunCatalog, private readonly inputs: RunInputs, private readonly selection: RunSelection) {}

  private batches(fills: string, selection: Selection, size: number, indices?: readonly number[]): RunItem[] {
    const source = planStep(this.run, sourceRef(this.run, fills))?.source;
    const scalars = this.run.plan.inputs.filter((input) => input.binding?.kind === bindings.from_record && sourceRef(this.run, input.binding.set) === sourceRef(this.run, fills)
      && executionGoals(this.run).some((goal) => goal.key === input.step && sourceRef(this.run, goal.repeat ?? this.run.plan.set?.ref ?? "") === sourceRef(this.run, fills))
      && !this.inputs.listInput(input));
    const groups = new Map<string, { readonly owner: OuterRecord | undefined; readonly indices: number[] }>();
    for (const [index] of selection.records.entries()) {
      const owner = selection.owners?.[index];
      const scope = [];
      for (let parent = owner; parent; parent = parent.outer) scope.push([parent.ref, parent.identity]);
      const values = scalars.map((input) => {
        const binding = input.binding;
        const value = binding?.kind === bindings.from_record && source !== undefined ? this.inputs.bound(selection.records[index], source[KEYS.records], binding.member, input.ref) : undefined;
        return [input.ref, value === undefined, value ?? null];
      });
      const key = canonicalJson([scope, values]);
      const group = groups.get(key) ?? { owner, indices: [] };
      group.indices.push(index);
      groups.set(key, group);
    }
    const items: RunItem[] = [];
    for (const { owner, indices: members } of groups.values()) {
      for (let start = 0; start < members.length; start += size) {
        const chosen = members.slice(start, start + size);
        const names = chosen.map((index) => selection.names[index] ?? "");
        const name = names.slice(0, limits.max_names).join(texts.list_separator);
        items.push({
          index: items.length, name: owner === undefined ? name : this.ownedName(fills, name, owner),
          ...(owner === undefined ? {} : { outer: owner }),
          batch: { records: chosen.map((index) => selection.records[index]), identities: chosen.map((index) => selection.identities[index]!), names, indices: chosen.map((index) => indices?.[index] ?? index) },
          batch_for: fills, steps: new Map(),
        });
      }
    }
    return items;
  }

  private ownedName(ref: string, name: string, owner: OuterRecord): string {
    const combined = executionScopes(this.run).some((scope) => scope.relations?.some((relation) => relation.child === ref && relation.parent === owner.ref) === true);
    return combined ? interleave(texts.combined_item, [owner.name, name]) : interleave(texts.nested_item, [name, owner.name]);
  }

  private namedItems(): RunItem[] {
    const single: RunItem[] = [{ index: 0, name: "", steps: new Map() }];
    const goal = executionGoals(this.run)[0];
    if (goal === undefined || executionGoals(this.run).length !== 1) return single;
    const over: { readonly input: PlanInput; readonly selection: Selection; readonly size: number }[] = [];
    for (const input of this.run.plan.inputs) {
      if (input.step !== goal.key || input.binding?.kind !== bindings.each) continue;
      const many = this.catalog.memberDocument(input)?.[KEYS.many];
      const maxItems = many?.[KEYS.max_items];
      const selection = this.run.selections.get(input.ref);
      if (many === undefined || maxItems === undefined || selection === undefined) continue;
      const shared = this.inputs.sharedCount(goal.key, many);
      if (selection.records.length + shared <= maxItems) continue;
      if (maxItems - shared < 1) throw new RunStop(stops.element_limit, interleave(texts.shared_limit_reached, [String(maxItems)]));
      over.push({ input, selection, size: maxItems - shared });
    }
    if (over.length === 0) return single;
    if (over.length > 1) throw new RunStop(stops.element_limit, interleave(texts.element_limit, [String(over[0]!.size), over.map((entry) => entry.input.member).join(texts.list_separator), String(over.reduce((count, entry) => count + entry.selection.records.length, 0))]));
    const [entry] = over;
    return this.batches(entry!.input.ref, entry!.selection, entry!.size);
  }

  afterReadsOnly(scope: PlanSet): boolean {
    const after = scope.after ?? [];
    return after.length > 0 && after.every((key) => planStep(this.run, key)?.effect === effects.read);
  }

  scopeReady(scope: PlanSet): boolean {
    return (scope.after ?? []).every((key) => {
      if (runsOnce(this.run, key)) return executionHeld(this.run, this.run.once, key)?.outcome === invoked.completed;
      const step = planStep(this.run, key);
      return step?.repeat !== undefined && this.run.loadedScopes?.has(step.repeat) &&
        this.run.items!.filter((item) => appliesToItem(step, item)).every((item) => item.withheld !== undefined || executionFailedRecord(this.run, item) || executionHeld(this.run, item, key)?.outcome === invoked.completed);
    });
  }

  async loadScope(scope: PlanSet): Promise<void> {
    const loaded = this.progress.beginScope();
    if (loaded.has(scope.ref)) return;
    const parents = scope.ancestors ?? (scope.outer ? [scope.outer] : []);
    const sources = [scope.ref, ...(scope.collections ?? []), ...parents].map((key) => sourceRef(this.run, key));
    await this.selection.resolve(readPrerequisites(this.run.plan.steps, sources));
    const members = await this.buildItems(scope);
    this.progress.appendScope(scope.ref, members, loaded);
  }

  async buildItems(only?: PlanSet): Promise<RunItem[]> {
    const set = this.run.plan.set;
    if (set === undefined) return this.namedItems();
    const items: RunItem[] = [];
    if (!only) this.progress.withheld([]);
    for (const input of this.run.plan.inputs) {
      if (input.binding?.kind !== bindings.set || input.binding.files === undefined) continue;
      const found = await inventoryFileSelection(this.deps.invoker, input.binding.files, executionGoals(this.run).filter((goal) => goal.repeat === input.ref), () => executionWorkBudget(this.signal));
      this.selection.remember(input.ref, found.selection);
      this.fileItems.set(input.ref, found.items);
    }
    for (const scope of only ? [only] : executionScopes(this.run)) {
      const chain = [...(scope.ancestors ?? (scope.outer ? [scope.outer] : [])), scope.ref];
      for (const ref of chain) {
        const original = sourceRef(this.run, ref);
        const source = original === ref ? undefined : original;
        if (source !== undefined && !this.run.selections.has(ref)) {
          const selection = this.run.selections.get(source);
          if (selection !== undefined) this.selection.remember(ref, selection);
        }
      }
      for (let i = 1; i < chain.length; i++) {
        const inner = chain[i]!;
        const outer = chain[i - 1]!;
        const relation = scope.relations?.find((entry) => entry.child === inner && entry.parent === outer);
        if (relation !== undefined) await this.selection.relatedSelection(relation);
        else if (!(inner === scope.ref && scope.source_ref !== undefined)) await this.selection.nestedSelection(inner, outer);
      }
      for (const ref of scope.collections ?? []) {
        if (ref === scope.ref) continue;
        const source = sourceRef(this.run, ref);
        if (source !== ref && !this.run.selections.has(ref)) {
          const selection = this.run.selections.get(source);
          if (selection !== undefined) this.selection.remember(ref, selection);
        }
        if (scope.outer !== undefined) await this.selection.nestedSelection(ref, scope.outer);
      }
      const members = scope.collections === undefined ? this.itemsForSet(scope) : jointCollectionItems(scope.collections, this.run.selections, (ref, item) => {
        const input = executionInput(this.run, ref) ?? executionInput(this.run, sourceRef(this.run, ref));
        const many = input === undefined ? undefined : this.catalog.memberDocument(input)?.[KEYS.many];
        const maximum = many?.[KEYS.max_items];
        return maximum === undefined ? undefined : maximum - this.inputs.sharedCount(input!.step, many!, item);
      });
      for (const item of members) items.push(this.run.plan.sets ? { ...item, setRef: scope.ref, index: items.length } : item);
    }
    if (!only && items.length === 0 && !this.run.withheld.length && !this.run.plan.set?.once?.length && executionGoals(this.run).some((goal) => goal.effect === effects.write)) throw new RunStop(stops.empty_set, this.run.notes.at(-1) ?? texts.not_sent);
    return items;
  }

  private itemsForSet(set: NonNullable<Plan["set"]>): RunItem[] {
    const owners = this.run.selections.get(set.ref)?.owners;
    const selection = this.run.selections.get(set.ref);
    const step = planStep(this.run, sourceRef(this.run, set.ref));
    const files = this.fileItems.get(sourceRef(this.run, set.ref));
    if (files !== undefined) return files.map((item) => ({ ...item, steps: new Map() }));
    if (selection === undefined || step?.source === undefined) throw new RunStop(stops.stalled, texts.not_sent);
    const writers = executionGoals(this.run).filter((goal) => goal.effect === effects.write && !runsOnce(this.run, goal.key) && (!this.run.plan.sets || goal.repeat === set.ref));
    const reasons = selection.records.map((record) => {
      const origin = recordOrigin(this.run, record);
      const refused = origin === undefined ? undefined : writers.find((goal) => !origin.writes.includes(goal.operation));
      return origin === undefined || refused === undefined ? undefined : { found_through: origin.operation, reason: interleave(texts.withheld, [origin.operation, refused.operation]) };
    });
    this.progress.withheld(this.run.withheld.concat(reasons.flatMap((entry, index): Withheld[] => entry === undefined ? [] : [{ name: selection.names[index] ?? "", id: selection.identities[index] ?? null, ...entry }])));
    if (!set.fills) {
      return selection.records.map((record, index) => {
        const owner = owners?.[index];
        const name = selection.names[index] ?? "";
        return { index, name: owner === undefined ? name : interleave(texts.nested_item, [name, owner.name]), record, identity: selection.identities[index]!, ...(owner === undefined ? {} : { outer: owner }), ...(reasons[index] === undefined ? {} : { withheld: reasons[index].reason }), steps: new Map() };
      });
    }
    const input = executionInput(this.run, set.ref) ?? executionInput(this.run, sourceRef(this.run, set.ref));
    const member = input === undefined ? undefined : this.catalog.memberDocument(input);
    const many = member?.[KEYS.many];
    const maxItems = many?.[KEYS.max_items];
    const shared = many === undefined ? 0 : this.inputs.sharedCount(set.step, many);
    if (maxItems !== undefined && maxItems - shared < 1) throw new RunStop(stops.element_limit, interleave(texts.shared_limit_reached, [String(maxItems)]));
    const size = maxItems === undefined ? selection.records.length : maxItems - shared;
    const kept = selection.records.map((_, index) => index).filter((index) => reasons[index] === undefined);
    const sendable: Selection = kept.length === selection.records.length ? selection : { ...selection, records: kept.map((index) => selection.records[index]), identities: kept.map((index) => selection.identities[index]!), names: kept.map((index) => selection.names[index] ?? ""), ...(owners === undefined ? {} : { owners: kept.map((index) => owners[index]!) }) };
    return this.batches(set.ref, sendable, size, kept);
  }
}
