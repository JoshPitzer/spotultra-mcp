import { atIndex, held, inputReference, isWritten, parentPathParameter, bindings, readerKinds, valueKinds, withAt, type Binding, type ContextBinding, type ElementLookup, type FileFill, type FileUse, type PlanInput, type PlanStep } from "../planning/execution-contract.js";
import type { RunSelectionState, RunProgressState, InputsCapability, RunItemView } from "./state.js";
import { probeText } from "./match-question.js";
import { canonicalJson, KEYS, catalogConfig, executionConfig, interleave, isArrayMember, isIdentitySource, isObject, readPath, shortMember, takesList, ARRAY_MEMBER_PREFIX, shared, type ContentCarry, type IdentitySource, type JobState, type JsonObject, type JsonValue, type ManyInput } from "@spotultra/server-core";
import { linkedOrigin, resultItem, sourceRef, recordOrigin, runsOnce, planStep } from "./run-facts.js";
import { RunStop } from "./run-errors.js";
import { runsConfig } from "./config.js";
import { memberValue, recordName, sendsDerived, sentIdentity } from "./match.js";
import { convertedSays } from "./record-explanation.js";
import type { OuterRecord, PendingValue, PendingWrite, RecordOrigin, ReviewedWrite, Selection, StepResult } from "./types.js";
import { assemble, FileReference, ownViolations, placed, splitFiles, type MemberValue } from "./values.js";
import { joinParts, joinedKinds } from "./joined-parts.js";
import type { RunnerDependencies } from "./runner-types.js";
import { handedScalar, type RunTokens } from "./tokens.js";
import type { RunCatalog } from "./execution-catalog.js";
import { executionInput, executionHeld, executionGoals, executionAccepted, executionRequirements } from "./execution-facts.js";
import { executionForRecord, executionViolationsSay } from "./execution-failures.js";

const { codes, limits, texts } = runsConfig;
const { addresses } = shared;

const outcomes = codes.outcomes;
const stops = codes.stop_reasons;
const invoked = executionConfig.invoke.statuses;
const effects = catalogConfig.effects;
const unfitted: readonly string[] = [bindings.value, bindings.elements, bindings.defaulted, bindings.joined, bindings.file, bindings.files];
const formatNames: Readonly<Record<string, string>> = texts.format_names;
const formatName = (format: string | undefined): string => formatNames[format ?? ""] ?? format ?? "";

function statesIdentity(source: IdentitySource, recordMember: string): boolean {
  return source[KEYS.identity] === recordMember && !sendsDerived(source);
}

export class Waiting {}

class StandIn {
  constructor(readonly producer: string, readonly returns: string) {}
}

type Resolved = unknown;

export type KnownValues = ReadonlyMap<string, Resolved>;

type InputEvaluation = StandInEvaluation | KnownEvaluation | undefined;

export interface SealedValues {
  readonly entries: MemberValue[];
  readonly pending: readonly PendingValue[];
}

class KnownEvaluation {
  constructor(readonly values: KnownValues) {}
}

function knownEvaluation(values: KnownValues | undefined): InputEvaluation {
  return values === undefined ? undefined : new KnownEvaluation(values);
}

abstract class StandInEvaluation {
  readonly substituted = new Set<string>();
  incomplete = false;

  constructor(private readonly placeholder: (input: PlanInput) => Resolved) {}

  abstract awaits(producer: string, result: Readonly<StepResult> | undefined): boolean;
  abstract replaces(input: PlanInput, resolved: Resolved): boolean;
  begin(_input: PlanInput): void {}
  awaited(_producer: string, _returns: string, _text?: string): void {}

  standIn(input: PlanInput): Resolved {
    this.substituted.add(input.member);
    const value = this.placeholder(input);
    if (value === undefined) this.incomplete = true;
    return value;
  }
}

class RehearsalEvaluation extends StandInEvaluation {
  awaits(_producer: string, result: Readonly<StepResult> | undefined): boolean {
    return result === undefined || result.outcome === outcomes.awaiting_confirmation;
  }

  replaces(input: PlanInput, resolved: Resolved): boolean {
    return resolved instanceof StandIn || resolved === undefined && input.binding !== undefined && input.binding.kind !== bindings.value;
  }
}

class SealedEvaluation extends StandInEvaluation {
  readonly pending: PendingValue[] = [];
  private member = "";
  private reached = false;

  constructor(placeholder: (input: PlanInput) => Resolved, private readonly producers: readonly string[]) { super(placeholder); }

  awaits(producer: string): boolean { return this.producers.includes(producer); }

  replaces(_input: PlanInput, resolved: Resolved): boolean {
    return resolved instanceof StandIn || resolved === undefined && this.reached;
  }

  override begin(input: PlanInput): void {
    this.member = input.member;
    this.reached = false;
  }

  override awaited(step: string, returns: string, text?: string): void {
    this.reached = true;
    if (this.pending.some((entry) => entry.member === this.member && entry.step === step && entry.returns === returns && entry.text === text)) return;
    this.pending.push({ member: this.member, step, returns, ...(text === undefined ? {} : { text }) });
  }
}

export class RunInputs {
  private readonly allowed = new Map<number, readonly JsonValue[]>();
  private readonly placeholder = (input: PlanInput): Resolved => this.catalog.preparedForm(planStep(this.run, input.step)?.operation ?? "")?.standIn(input.member);

  constructor(private readonly deps: Pick<RunnerDependencies, "corpus" | "invoker">, private readonly run: InputsCapability, private readonly progress: Pick<RunProgressState, "forgetResult">, private readonly selections: Pick<RunSelectionState, "selectedAt">, private readonly catalog: Pick<RunCatalog, "lists" | "memberDocument" | "preparedForm" | "selectSource" | "slots" | "sourceOperation">, private readonly tokens: Pick<RunTokens, "extract" | "token">) {}

  async prepareAllowed(): Promise<void> {
    for (const input of this.run.plan.inputs) {
      if (input.binding?.kind === bindings.same_record && input.binding.allowed !== undefined && !this.allowed.has(input.binding.allowed)) this.allowed.set(input.binding.allowed, await this.deps.corpus.enumValues(input.binding.allowed));
    }
  }

  bound(record: unknown, records: string, member: string, ref: string): unknown {
    const origin = recordOrigin(this.run, record);
    if (origin !== undefined && !origin.members.has(member)) throw new RunStop(stops.in_kind_member_unmapped, interleave(texts.in_kind_member_unmapped, [shortMember(records, member), origin.operation, ref]));
    return memberValue(record, records, member);
  }

  sentIdentity(record: unknown, source: IdentitySource, ref: string): JsonValue | undefined {
    return sentIdentity(source, (member) => this.bound(record, source[KEYS.records], member, ref));
  }

  resolveBinding(input: PlanInput, binding: Binding | undefined, item?: RunItemView, values?: KnownValues): Resolved {
    return this.evaluateBinding(input, binding, item, knownEvaluation(values));
  }

  private evaluateBinding(input: PlanInput, binding: Binding | undefined, item: RunItemView | undefined, evaluation: InputEvaluation): Resolved {
    if (binding === undefined) return undefined;
    const batch = this.batchOf(item, input.ref);
    if (batch !== undefined) return batch.identities;
    switch (binding.kind) {
      case bindings.value: return binding.value;
      case bindings.token: return this.tokens.token(binding.token, input.ref).value;
      case bindings.file: return this.fileReference(input, binding, item, evaluation);
      case bindings.files: return binding.files.map((use) => isWritten(use) ? use.content : this.fileReference(input, use, item, evaluation));
      case bindings.select: return binding.token === undefined ? this.selections.selectedAt(binding.step, item)?.identities[0] : this.tokens.token(binding.token, input.ref, this.catalog.sourceOperation(input, binding.step)).value;
      case bindings.each: return item?.batch_for === input.ref ? item.batch?.identities : this.selections.selectedAt(input.ref, item)?.identities;
      case bindings.elements: case bindings.defaulted: return this.elements(input, binding.value, binding.lookups, item);
      case bindings.joined: {
        const joined = joinParts(input.ref, binding.parts, binding.separator, { input: (part) => { const target = executionInput(this.run, part); return target === undefined ? undefined : this.evaluateBinding(target, target.binding, item, evaluation); } });
        return joined.kind === joinedKinds.text ? joined.text : undefined;
      }
      case bindings.set: {
        if (item === undefined) return undefined;
        if (binding.files !== undefined) return typeof item.identity === "string" ? new FileReference(item.identity) : undefined;
        const parent = this.ancestor(item, binding.step);
        if (parent) return this.wholeList(input) ? [parent.identity] : parent.identity;
        if (item.setRef !== undefined && sourceRef(this.run, binding.step) !== sourceRef(this.run, item.setRef)) return undefined;
        return item.batch_for === binding.step ? item.batch?.identities : item.identity;
      }
      case bindings.same_as: {
        if (item?.setRef === input.ref) return item.batch?.identities ?? item.identity;
        const target = executionInput(this.run, binding.ref);
        return target === undefined ? undefined : this.evaluateBinding(target, target.binding, item, evaluation);
      }
      case bindings.context: {
        const value = this.contextValue(input, binding, item, evaluation);
        return binding.suffix !== undefined && typeof value === "string" ? value + binding.suffix : value;
      }
      case bindings.from_record: {
        const file = executionInput(this.run, sourceRef(this.run, binding.set))?.binding;
        if (file?.kind === bindings.set && file.files !== undefined) {
          const record = this.ancestor(item, binding.set)?.record ?? item?.record;
          return isObject(record) ? record[binding.member] as Resolved : undefined;
        }
        const set = planStep(this.run, sourceRef(this.run, binding.set));
        if (set?.source === undefined) return undefined;
        const owner = this.ancestor(item, binding.set);
        if (owner !== undefined) {
          const value = this.bound(owner.record, set.source[KEYS.records], binding.member, input.ref);
          return this.wholeList(input) && !Array.isArray(value) ? [value] : value;
        }
        const batch = this.batchOf(item, binding.set);
        const records = batch?.records ?? (item?.batch_for !== undefined && sourceRef(this.run, item.batch_for) === sourceRef(this.run, binding.set) ? item.batch?.records : undefined);
        if (records !== undefined) {
          return this.placed(input, records.map((record) => this.bound(record, set.source![KEYS.records], binding.member, input.ref)));
        }
        return item?.record === undefined ? undefined : this.bound(item.record, set.source[KEYS.records], binding.member, input.ref);
      }

      case bindings.hand_over: return this.withCarried(input, binding.step, binding.carries, this.handedOver(input, binding, binding.state, item, evaluation), item, evaluation);
      case bindings.same_record: return this.allowedCopy(input, binding.allowed, this.sameRecord(binding.anchor, binding.record_member, item, evaluation));
      default: return undefined;
    }
  }

  private contextValue(input: PlanInput, binding: ContextBinding, item: RunItemView | undefined, evaluation: InputEvaluation): Resolved {
    if (evaluation instanceof KnownEvaluation && evaluation.values.has(binding.ref)) return evaluation.values.get(binding.ref);
    if (item?.conditionValues?.has(binding.ref)) return item.conditionValues.get(binding.ref);
    const target = executionInput(this.run, binding.ref);
    if (target === undefined) return this.selections.selectedAt(binding.ref, item)?.identities[0];
    const value = this.evaluateBinding(target, target.binding, item, evaluation);
    if (binding.at !== undefined) return atIndex(value, binding.at);
    return Array.isArray(value) ? this.placed(input, value) : value;
  }

  private elements(input: PlanInput, value: JsonValue, lookups: readonly ElementLookup[], item: RunItemView | undefined): Resolved {
    let filled = value;
    for (const lookup of lookups) {
      const identity = this.selections.selectedAt(lookup.step, item)?.identities[0];
      if (identity === undefined) return undefined;
      filled = withAt(filled, lookup.at, this.fit(input, identity));
    }
    return filled;
  }

  private placed(input: PlanInput, values: readonly unknown[]): Resolved {
    if (this.listInput(input)) return values;
    if (values.some((value) => canonicalJson(value ?? null) !== canonicalJson(values[0] ?? null))) throw new RunStop(stops.value_unplaceable, interleave(texts.value_unplaceable, [input.member, planStep(this.run, input.step)?.operation ?? ""]));
    return values[0];
  }

  private batchOf(item: RunItemView | undefined, ref: string): Selection | undefined {
    return item?.batches?.get(ref) ?? item?.batches?.get(sourceRef(this.run, ref));
  }

  private ancestor(item: RunItemView | undefined, ref: string): OuterRecord | undefined {
    for (let owner = item?.outer; owner; owner = owner.outer) if (sourceRef(this.run, owner.ref) === sourceRef(this.run, ref)) return owner;
    return undefined;
  }

  anchorRecords(anchorRef: string, item?: RunItemView): { readonly records: readonly unknown[]; readonly many: boolean } | undefined {
    const batch = this.batchOf(item, anchorRef);
    if (batch !== undefined) return { records: batch.records, many: true };
    const anchor = executionInput(this.run, anchorRef);
    const binding = anchor?.binding;
    if (binding === undefined) return undefined;
    if (binding.kind === bindings.same_as) {
      if (item?.setRef === anchorRef) return { records: item.batch?.records ?? (item.record === undefined ? [] : [item.record]), many: item.batch !== undefined };
      return this.anchorRecords(binding.ref, item);
    }
    if (binding.kind === bindings.elements) {
      const value = binding.value;
      if (!Array.isArray(value) || binding.lookups.some((lookup) => lookup.at.length !== 1)) return undefined;
      return { records: value.map((_, index) => { const lookup = binding.lookups.find((entry) => entry.at[0] === index); return lookup === undefined ? undefined : this.selections.selectedAt(lookup.step, item)?.records[0]; }), many: true };
    }
    if (binding.kind === bindings.context) {
      const found = this.anchorRecords(binding.ref, item);
      if (found === undefined || binding.at === undefined || !found.many) return found;
      const [index, ...deeper] = binding.at;
      return index !== undefined && !deeper.length ? { records: [found.records[index]], many: false } : undefined;
    }
    if (binding.kind === bindings.select) return { records: binding.token === undefined ? this.selections.selectedAt(binding.step, item)?.records.slice(0, 1) ?? [] : [this.tokens.token(binding.token, anchorRef, this.catalog.sourceOperation(anchor!, binding.step)).record], many: false };
    if (binding.kind === bindings.each) return { records: item?.batch_for === anchorRef ? item.batch?.records ?? [] : this.selections.selectedAt(anchorRef, item)?.records ?? [], many: true };
    if (binding.kind === bindings.set && item !== undefined) {
      const owner = this.ancestor(item, binding.step);
      if (owner) return { records: [owner.record], many: false };
      if (item.setRef !== undefined && sourceRef(this.run, binding.step) !== sourceRef(this.run, item.setRef)) return undefined;
      return item.batch_for === binding.step ? { records: item.batch?.records ?? [], many: true } : { records: item.record === undefined ? [] : [item.record], many: false };
    }
    return undefined;
  }

  private allowedCopy(input: PlanInput, allowed: number | undefined, value: Resolved): Resolved {
    if (allowed === undefined || value === undefined) return value;
    const permitted = this.allowed.get(allowed) ?? [];
    for (const entry of Array.isArray(value) ? value : [value]) {
      if (!permitted.some((candidate) => candidate === entry)) throw new RunStop(stops.not_allowed_copy, interleave(texts.not_allowed_copy, [JSON.stringify(entry), input.ref]));
    }
    return value;
  }

  private sameRecord(anchorRef: string, recordMember: string, item: RunItemView | undefined, evaluation: InputEvaluation): Resolved {
    const found = this.anchorRecords(anchorRef, item);
    const anchor = executionInput(this.run, anchorRef);
    const binding = anchor?.binding;
    if (binding?.kind === bindings.elements) return found === undefined ? undefined : found.records.map((record, index) => {
      const step = planStep(this.run, binding.lookups.find((lookup) => lookup.at[0] === index)?.step ?? "");
      return record === undefined || step?.source === undefined ? undefined : this.bound(record, step.source[KEYS.records], recordMember, anchorRef);
    });
    const stepKey = binding?.kind === bindings.set || binding?.kind === bindings.select ? binding.step : anchorRef;
    const source = this.catalog.selectSource(anchor, stepKey);
    if (source === undefined) return undefined;
    if (found === undefined) return anchor !== undefined && statesIdentity(source, recordMember) ? this.evaluateBinding(anchor, binding, item, evaluation) : undefined;
    const values = found.records.map((record) => this.bound(record, source[KEYS.records], recordMember, anchorRef));
    return found.many ? values : values[0];
  }

  private fileReference(input: PlanInput, { path, fill }: FileUse, item: RunItemView | undefined, evaluation: InputEvaluation): FileReference {
    if (fill === undefined) return new FileReference(path);
    return new FileReference(path, Object.fromEntries(Object.entries(fill).map(([text, handed]) => {
      const value = this.handedOver(input, handed, undefined, item, evaluation, text);
      if (value instanceof StandIn) return [text, text];
      if (!handedScalar(value)) throw new RunStop(stops.handed_value_missing, interleave(texts.handed_value_not_text, [JSON.stringify(text), input.ref, handed.step]));
      return [text, String(value)];
    })));
  }

  private handedOver(input: PlanInput, handed: FileFill, state: JobState | undefined, item: RunItemView | undefined, evaluation: InputEvaluation, text?: string): Resolved {
    const { step: producer, returns } = handed;
    const result = executionHeld(this.run, item, producer);
    if (evaluation instanceof StandInEvaluation && evaluation.awaits(producer, result)) {
      evaluation.awaited(producer, returns, text);
      return new StandIn(producer, returns);
    }
    const saved = result?.returned?.find((entry) => entry.ref === input.ref && entry.text === text);
    if (saved !== undefined) return saved.value;
    if (result === undefined || !(result.outcome === invoked.completed || result.outcome === invoked.accepted && state !== undefined)) throw new Waiting();
    return this.tokens.extract(input, handed, result);
  }

  private withCarried(input: PlanInput, producer: string, carries: readonly ContentCarry[] | undefined, value: Resolved, item: RunItemView | undefined, evaluation: InputEvaluation): Resolved {
    if (carries === undefined || !isObject(value)) return value;
    let sent: MemberValue[];
    try { sent = this.evaluateMembers(producer, resultItem(this.run, item, producer), evaluation); } catch { return value; }
    let filled: Record<string, unknown> = value as Record<string, unknown>;
    for (const carry of carries) {
      const path = carry[KEYS.input].startsWith(input.member + addresses.member_separator) ? carry[KEYS.input].slice(input.member.length + addresses.member_separator.length).split(addresses.member_separator) : [];
      const given = sent.find((entry) => entry.member === carry[KEYS.from_producer])?.value;
      const present = path.length ? readPath(filled, path) : null;
      if (!path.length || given === undefined || present !== undefined && present !== null) continue;
      filled = placed(filled, path, given);
    }
    return filled;
  }

  memberValues(stepKey: string, item?: RunItemView, values?: KnownValues): MemberValue[] {
    return this.evaluateMembers(stepKey, item, knownEvaluation(values));
  }

  private evaluateMembers(stepKey: string, item: RunItemView | undefined, evaluation: InputEvaluation): MemberValue[] {
    const entries: MemberValue[] = [];
    for (const input of this.run.plan.inputs) {
      if (input.step !== stepKey) continue;
      const standing = evaluation instanceof StandInEvaluation ? evaluation : undefined;
      standing?.begin(input);
      const resolved = this.evaluateBinding(input, input.binding, item, evaluation);
      const value = standing?.replaces(input, resolved) ? standing.standIn(input) : resolved;
      if (value !== undefined) entries.push({ member: input.member, value: held(this.fitted(input, value), input.absent ?? []) });
    }
    return entries;
  }

  sealedValues(stepKey: string, item: RunItemView, producers: readonly string[]): SealedValues | undefined {
    const evaluation = new SealedEvaluation(this.placeholder, producers);
    try {
      const entries = this.evaluateMembers(stepKey, item, evaluation);
      return evaluation.incomplete || evaluation.pending.some((value) => this.listed(value)) ? undefined : { entries, pending: evaluation.pending };
    } catch { return undefined; }
  }

  private listed({ step: key, returns }: PendingValue): boolean {
    const step = planStep(this.run, key);
    return step?.effect === effects.read && (isArrayMember(returns) || this.catalog.lists(step.operation).some((list) => list[KEYS.records].startsWith(returns)));
  }

  async rehearse(goals: readonly PlanStep[], items: readonly RunItemView[], pending: readonly (PendingWrite | ReviewedWrite)[]): Promise<void> {
    for (const item of items) {
      const first = goals.find((goal) => executionHeld(this.run, item, goal.key)?.outcome === outcomes.awaiting_confirmation || pending.some((write) => write.step === goal.key && write.item === item.index));
      if (first === undefined || item.withheld !== undefined) continue;
      for (const goal of goals.slice(goals.indexOf(first) + 1)) {
        if (goal.effect !== effects.write || item.steps.get(goal.key) !== undefined || runsOnce(this.run, goal.key) !== (item === this.run.once)) continue;
        const evaluation = new RehearsalEvaluation(this.placeholder);
        let entries: MemberValue[] | undefined;
        try { entries = this.evaluateMembers(goal.key, item, evaluation); }
        catch { entries = undefined; }
        if (entries === undefined || evaluation.incomplete) continue;
        const entry = this.deps.corpus.operation(goal.operation)!;
        const attempt = await this.deps.invoker.compose({ plane: entry.plane, id: entry.reference_id, ...splitFiles(assemble(entries, await this.catalog.slots(goal.operation)), executionConfig.files) });
        if (!("error" in attempt)) { this.deps.invoker.release(attempt.composed); continue; }
        const violations = Array.isArray(attempt.error.violations) ? attempt.error.violations.filter(isObject) : [];
        const own = ownViolations(violations, evaluation.substituted, await this.catalog.slots(goal.operation));
        if (violations.length > 0 && own.length === 0) continue;
        for (const write of pending) if ("composed" in write) this.deps.invoker.release(write.composed);
        for (const write of pending) this.progress.forgetResult(write.item === this.run.once?.index && runsOnce(this.run, write.step) ? this.run.once : this.run.items?.find((candidate) => candidate.index === write.item), write.step);
        throw new RunStop(stops.compose_refused, interleave(texts.later_write_refused, [goal.operation, first.operation, executionForRecord(item.name), executionViolationsSay({ ...attempt.error, violations: own })]), undefined, undefined, { operation: goal.operation, after: first.operation, error: { ...attempt.error, violations: own } as JsonObject });
      }
    }
  }

  private fitted(input: PlanInput, value: Resolved): Resolved {
    if (input.binding === undefined || unfitted.includes(input.binding.kind)) return value;
    return Array.isArray(value) ? value.map((entry) => this.fit(input, entry)) : this.fit(input, value);
  }

  private fit<T>(input: PlanInput, entry: T): T | JsonValue {
    const fit = this.catalog.preparedForm(planStep(this.run, input.step)?.operation ?? "")?.fit;
    if (fit === undefined || typeof entry !== "string") return entry;
    const made = fit(input.member, entry);
    if (made.misfit === true) throw new RunStop(stops.format_misfit, interleave(texts.format_misfit, [JSON.stringify(entry), formatName(made.from), input.ref, formatName(made.to)]));
    if (made.read !== undefined && !this.run.conversions.some((known) => known.ref === input.ref && known.read === made.read)) { this.run.conversions.push({ ref: input.ref, read: made.read, sent: made.value, from: made.from ?? "", to: made.to ?? "" }); if (this.run.conversions.length <= limits.max_names) this.run.notes.push(convertedSays(this.run.conversions.at(-1)!)); }
    return made.value;
  }

  splittable(input: PlanInput): boolean {
    const goals = executionGoals(this.run);
    return this.run.plan.set === undefined && goals.length === 1 && goals[0]!.key === input.step;
  }

  checkElements(input: PlanInput, many: ManyInput, selected: readonly unknown[], split: boolean): void {
    const maxItems = many[KEYS.max_items];
    if (maxItems === undefined || split) return;
    const shared = this.sharedCount(input.step, many);
    if (selected.length + shared > maxItems) throw new RunStop(stops.element_limit, interleave(texts.element_limit, [String(maxItems), [input.member, ...many[KEYS.max_items_shared_with] ?? []].join(texts.list_separator), String(selected.length + shared)]));
  }

  sharedCount(stepKey: string, many: ManyInput, item?: RunItemView): number {
    return (many[KEYS.max_items_shared_with] ?? []).reduce((count, other) => {
      const otherInput = executionInput(this.run, inputReference(stepKey, other));
      if (otherInput === undefined || otherInput.binding?.kind === bindings.each && !this.run.selections.has(otherInput.ref)) return count;
      const value = this.resolveBinding(otherInput, otherInput.binding, item);
      return count + (Array.isArray(value) ? value.length : value === undefined ? 0 : 1);
    }, 0);
  }

  listInput(input: PlanInput): boolean {
    const member = this.catalog.memberDocument(input);
    return member === undefined ? isArrayMember(input.member) : takesList(member);
  }

  private wholeList(input: PlanInput): boolean {
    return this.catalog.memberDocument(input)?.[KEYS.many] !== undefined && !input.member.includes(ARRAY_MEMBER_PREFIX);
  }

  verifyReusedScopes(goal: PlanStep, item: RunItemView, producers: readonly string[]): void {
    const evaluation = new SealedEvaluation(this.placeholder, producers);
    for (const input of this.run.plan.inputs) {
      if (input.step !== goal.key || input.binding?.kind !== bindings.same_as) continue;
      const source = this.catalog.memberDocument(input)?.[KEYS.source];
      if (!isIdentitySource(source)) continue;
      const original = executionInput(this.run, linkedOrigin(this.run, input.binding.ref, [bindings.same_as]));
      if (!original) continue;
      const producer = resultItem(this.run, item, original.step) ?? item;
      for (const context of source[KEYS.context] ?? []) {
        const from = context[KEYS.from];
        if (from === undefined) continue;
        const used = executionInput(this.run, inputReference(original.ref, context[KEYS.input]));
        const requested = executionInput(this.run, inputReference(goal.key, from));
        if (!used || !requested) continue;
        const earlier = this.evaluateBinding(used, used.binding, producer, evaluation);
        const current = this.evaluateBinding(requested, requested.binding, item, evaluation);
        if (earlier !== undefined && current !== undefined && canonicalJson(earlier) !== canonicalJson(current)) {
          throw new RunStop(stops.selection_scope_mismatch, texts.selection_scope_mismatch, undefined, undefined,
            { input: input.ref, same_as: original.ref, owner_input: requested.ref, selected_owner: String(earlier), requested_owner: String(current) });
        }
      }
    }
  }

  takenRecords(goal: PlanStep, item: RunItemView): void {
    for (const input of this.run.plan.inputs) {
      if (input.step !== goal.key || input.kind !== valueKinds.identity) continue;
      const rules = this.catalog.memberDocument(input)?.[KEYS.records];
      const source = this.catalog.memberDocument(input)?.[KEYS.source];
      if (rules === undefined || !isIdentitySource(source)) continue;
      const records = this.anchorRecords(input.ref, item)?.records ?? [];
      for (const [taken, requirement] of executionRequirements(rules)) {
        const refused = records.filter((record) => !executionAccepted(record, source[KEYS.records], requirement, taken));
        if (refused.length) throw new RunStop(stops.element_requirement, interleave(taken ? texts.element_requirement : texts.record_not_taken, [shortMember(source[KEYS.records], requirement[KEYS.member]), JSON.stringify(requirement[KEYS.values]), refused.map((record) => recordName(record, source)).join(texts.list_separator), rules[KEYS.reason]]), undefined, undefined, { operation: goal.operation, input: input.ref, basis: rules[KEYS.basis] });
      }
    }
  }

  targetOrigin(goal: PlanStep, item: RunItemView): RecordOrigin | undefined {
    for (const input of this.run.plan.inputs) {
      if (input.step !== goal.key) continue;
      const ref = input.binding?.kind === bindings.context ? input.binding.ref : input.ref;
      for (const record of this.anchorRecords(ref, item)?.records ?? []) {
        const origin = recordOrigin(this.run, record);
        if (origin !== undefined && !origin.writes.includes(goal.operation)) return origin;
      }
    }
    return undefined;
  }

  unlistedTarget(goal: PlanStep, item: RunItemView): void {
    const path = this.deps.corpus.operation(goal.operation)?.path ?? "";
    for (const input of this.run.plan.inputs) {
      if (input.step !== goal.key || input.kind !== valueKinds.identity || parentPathParameter(path, input.member)) continue;
      const ref = input.binding?.kind === bindings.context ? input.binding.ref : input.ref;
      for (const record of this.anchorRecords(ref, item)?.records ?? []) {
        const report = record !== null && typeof record === "object" ? this.run.unlisted.get(record) : undefined;
        if (report === undefined || report.proven_by.kind === readerKinds.record) continue;
        const recordRead = report.tried.find((entry) => entry.kind === readerKinds.record);
        throw new RunStop(stops.outside_list_target, interleave(texts.outside_list_target, [String(report.id), report.collection, recordRead === undefined ? texts.no_record_read : probeText(recordRead), goal.operation]));
      }
    }
  }
}
