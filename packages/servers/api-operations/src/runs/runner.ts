import { setTimeout as wait } from "node:timers/promises";
import { ownerKey } from "../execution/tickets.js";
import { executionConfig } from "../execution/config.js";
import { buildPlan, parsePlanRequest, type Answer, type Binding, type Plan, type PlanInput, type PlanningCorpus, type PlanStep, type Question, type SetCondition } from "../planning/index.js";
import type { ComposedInvocation, InvocationContext, InvocationOutcome, OperationInvoker } from "../ports/index.js";
import { digestHex } from "../shared/digest.js";
import { ApiOperationsError } from "../shared/errors.js";
import { isObject, type JsonObject, type JsonValue } from "../shared/json.js";
import { pattern } from "../shared/pattern.js";
import { interleave, isLoaded, memberName, readPath, selectedRecord, shortMember, type IdentitySource, type JobState, type ListEntry, type ManyInput, type Paging } from "../sources/index.js";
import { sourcesConfig } from "../sources/config.js";
import { runsConfig } from "./config.js";
import { equalValue, lookupCandidates, memberValue, recordName, recordShow, recordsOf, satisfies } from "./match.js";
import type { RunStore } from "./store.js";
import type { ListRead, PendingWrite, RecordToken, RunItem, RunState, Selection, StepResult } from "./types.js";
import { assemble, type MemberValue } from "./values.js";
import { runView } from "./view.js";
import { planningConfig } from "../planning/config.js";
import { shared } from "../shared/config.js";

const { errors, limits, texts } = runsConfig;
const { addresses } = sourcesConfig;
const placeholder = pattern(limits.placeholder);

type StopReason = "paused" | "compose_refused" | "token_unknown" | "handed_value_missing" | "lookup_after_write" | "list_incomplete" | "no_match" | "several_matches"
  | "empty_set" | "set_too_large" | "record_condition_ambiguous" | "state_inputs_unbound" | "state_undetermined" | "uncertain_earlier" | "not_allowed_copy" | "element_requirement" | "element_limit" | "stalled" | InvocationOutcome["status"];

type RunMode = "answers" | "confirm" | "continue" | "read";

type ProjectionKey = "select" | "max_items" | "max_bytes";

const runModes: readonly RunMode[] = ["answers", "confirm", "continue", "read"];
const projectionKeys: readonly ProjectionKey[] = ["select", "max_items", "max_bytes"];
const refSeparator = planningConfig.refs.separator;
const uncertainMessage = executionConfig.invoke.uncertain_message;
const pathSeparator = shared.paths.separator;

class RunStop extends Error {
  constructor(readonly reason: StopReason, readonly detail: string, readonly question?: Question, readonly outcome?: InvocationOutcome) {
    super(detail);
  }
}

class Waiting {
  constructor(readonly step: string) {}
}

type Resolved = unknown;

function refuse(entry: { readonly code: string; readonly message: string }): never {
  throw new ApiOperationsError(entry.code, entry.message);
}

function canonical(value: unknown): string {
  const sort = (item: unknown): unknown => Array.isArray(item) ? item.map(sort) : isObject(item) ? Object.fromEntries(Object.keys(item).sort().map((key) => [key, sort(item[key])])) : item;
  return JSON.stringify(sort(value));
}

export interface RunnerDependencies {
  readonly corpus: PlanningCorpus;
  readonly invoker: OperationInvoker;
  readonly store: RunStore;
  readonly now?: () => number;
  readonly sleep?: (milliseconds: number, signal?: AbortSignal) => Promise<void>;
}

export interface Runner {
  handle(request: JsonObject, context: InvocationContext, signal: AbortSignal): Promise<JsonObject>;
}

async function defaultSleep(milliseconds: number, signal?: AbortSignal): Promise<void> {
  await wait(milliseconds, undefined, signal === undefined ? {} : { signal });
}

class Execution {
  private readonly deadline: number;
  private nextWriteAt = 0;
  private readonly allowed = new Map<number, readonly JsonValue[]>();

  constructor(private readonly deps: RunnerDependencies, private readonly run: RunState, private readonly context: InvocationContext, private readonly signal: AbortSignal, private readonly now: () => number, private readonly sleep: (milliseconds: number, signal?: AbortSignal) => Promise<void>) {
    this.deadline = now() + limits.call_budget_ms;
  }

  private get plan(): Plan {
    return this.run.plan;
  }

  private input(ref: string): PlanInput | undefined {
    return this.plan.inputs.find((input) => input.ref === ref);
  }

  private step(key: string): PlanStep | undefined {
    return this.plan.steps.find((step) => step.key === key);
  }

  private owner(): string {
    return this.run.owner;
  }

  async advance(): Promise<void> {
    this.run.questions = [];
    delete this.run.stop;
    for (const input of this.plan.inputs) {
      if (input.binding?.kind === "same_record" && input.binding.allowed !== undefined && !this.allowed.has(input.binding.allowed)) this.allowed.set(input.binding.allowed, await this.deps.corpus.enumValues(input.binding.allowed));
    }
    try {
      for (const step of this.plan.steps) {
        if (step.role === "goal" || this.run.selections.has(step.key)) continue;
        await this.resolveStep(step);
      }
      if (this.run.items === undefined) this.run.items = await this.buildItems();
      await this.walk();
    } catch (error) {
      if (error instanceof RunStop) {
        this.run.stop = { reason: error.reason, detail: error.detail };
        if (error.question !== undefined) { this.run.questions = [error.question]; this.run.status = "needs_answer"; }
        else this.run.status = error.reason === "paused" ? "paused" : "stopped";
        return;
      }
      throw error;
    }
  }

  private async compose(operation: string, values: Readonly<Record<string, unknown>>): Promise<ComposedInvocation> {
    const entry = this.deps.corpus.operation(operation)!;
    const attempt = await this.deps.invoker.compose({ plane: entry.plane, id: entry.reference_id, values });
    if ("error" in attempt) throw new RunStop("compose_refused", interleave(texts.compose_refused, [operation, "", JSON.stringify(attempt.error)]));
    return attempt.composed;
  }

  private async read(operation: string, values: Readonly<Record<string, unknown>>, project: boolean): Promise<InvocationOutcome> {
    const composed = await this.compose(operation, values);
    let held = false;
    let rereads = 0;
    try {
      for (let attempt = 0; ; attempt += 1) {
        const outcome = await this.deps.invoker.send(composed, this.context, this.signal, { read_limits: limits.read_limits, ...(project ? { project: this.run.projection } : {}) });
        held = outcome.continuation !== undefined;
        if (composed.effect === "read" && outcome.error?.body_unreadable === true && rereads < limits.unreadable_read_retries) {
          rereads += 1;
          this.run.notes.push(interleave(texts.unreadable_reread, [operation]));
          continue;
        }
        if (outcome.status !== "throttled" || attempt >= limits.throttle_max_retries) return outcome;
        const wait = Math.min(outcome.retry_after_ms ?? limits.throttle_max_wait_ms, limits.throttle_max_wait_ms);
        this.run.notes.push(interleave(texts.throttled_pause, [String(wait)]));
        if (this.now() + wait > this.deadline) throw new RunStop("paused", interleave(texts.throttled_pause, [String(wait)]));
        await this.sleep(wait, this.signal);
      }
    } finally { if (!held) this.deps.invoker.release(composed); }
  }

  private async readList(operation: string, records: string, paging: Paging, values: Record<string, unknown>): Promise<ListRead> {
    const key = canonical([operation, values]);
    const cached = this.run.reads.get(key);
    if (cached !== undefined) return cached;
    const all: unknown[] = [];
    let complete = true;
    let pages = 0;
    if (paging.by === "offset" && paging.top !== undefined && paging.skip !== undefined) {
      const size = paging.page_size ?? limits.offset_page_size;
      let skip = 0;
      for (;;) {
        const outcome = await this.read(operation, { ...values, ...assemble([{ member: paging.top, value: size }, { member: paging.skip, value: skip }], await this.slots(operation)) }, false);
        if (outcome.status !== "completed") throw this.failure(operation, outcome);
        const page = recordsOf(outcome.body, records) ?? [];
        all.push(...page);
        pages += 1;
        if (page.length < size) break;
        skip += page.length;
        if (pages >= limits.read_limits.max_pages || all.length >= limits.read_limits.max_items) { complete = false; break; }
      }
    } else {
      const outcome = await this.read(operation, values, false);
      if (outcome.status !== "completed" && outcome.status !== "in_progress") throw this.failure(operation, outcome);
      all.push(...recordsOf(outcome.body, records) ?? []);
      complete = outcome.status === "completed" && outcome.complete !== false && paging.by !== "first-page-only";
      pages = 1;
    }
    const result: ListRead = { records: all, complete, first_page_only: paging.by === "first-page-only", pages };
    this.run.reads.set(key, result);
    return result;
  }

  private failure(operation: string, outcome: InvocationOutcome): RunStop {
    return new RunStop(outcome.status, JSON.stringify({ operation, http_status: outcome.http_status, ...(outcome.error ?? {}) }), undefined, outcome);
  }

  private async slots(operation: string): Promise<ReadonlySet<string>> {
    return (await this.deps.corpus.form(operation)).slot_keys;
  }

  private resolveBinding(input: PlanInput, binding: Binding | undefined, item?: RunItem): Resolved {
    if (binding === undefined) return undefined;
    switch (binding.kind) {
      case "value": return binding.value;
      case "token": return this.token(binding.token, input.ref).value;
      case "select": return binding.token === undefined ? this.run.selections.get(binding.step)?.identities[0] : this.token(binding.token, input.ref).value;
      case "each": return item?.batch_for === input.ref ? item.batch?.identities : this.run.selections.get(input.ref)?.identities;
      case "set": {
        if (item === undefined) return undefined;
        return this.plan.set?.fills ? item.batch?.identities : item.identity;
      }
      case "same_as": {
        const target = this.input(binding.ref);
        return target === undefined ? undefined : this.resolveBinding(target, target.binding, item);
      }
      case "context": {
        const target = this.input(binding.ref);
        if (target !== undefined) return this.resolveBinding(target, target.binding, item);
        return this.run.selections.get(binding.ref)?.identities[0];
      }
      case "from_record": {
        const set = this.plan.set === undefined ? undefined : this.step(this.plan.set.ref);
        return item?.record === undefined || set?.source === undefined ? undefined : memberValue(item.record, set.source.records, binding.member);
      }
      case "hand_over": return this.handedOver(input, binding.step, binding.returns, binding.state, item);
      case "same_record": return this.allowedCopy(input, binding.allowed, this.sameRecord(binding.anchor, binding.record_member, item));
      default: return undefined;
    }
  }

  private token(key: string, ref: string, operation?: string): RecordToken {
    const token = this.deps.store.resolve(key, this.owner());
    if (token === undefined || operation !== undefined && (token.kind !== "record" || token.operation !== operation)) throw new RunStop("token_unknown", interleave(texts.token_unknown, [ref]));
    return token;
  }

  private anchorRecords(anchorRef: string, item?: RunItem): { readonly records: readonly unknown[]; readonly many: boolean } | undefined {
    const anchor = this.input(anchorRef);
    const binding = anchor?.binding;
    if (binding === undefined) return undefined;
    if (binding.kind === "same_as") return this.anchorRecords(binding.ref, item);
    if (binding.kind === "select") return { records: binding.token === undefined ? this.run.selections.get(binding.step)?.records.slice(0, 1) ?? [] : [this.token(binding.token, anchorRef).record], many: false };
    if (binding.kind === "each") return { records: item?.batch_for === anchorRef ? item.batch?.records ?? [] : this.run.selections.get(anchorRef)?.records ?? [], many: true };
    if (binding.kind === "set" && item !== undefined) return this.plan.set?.fills ? { records: item.batch?.records ?? [], many: true } : { records: item.record === undefined ? [] : [item.record], many: false };
    return undefined;
  }

  private allowedCopy(input: PlanInput, allowed: number | undefined, value: Resolved): Resolved {
    if (allowed === undefined || value === undefined) return value;
    const permitted = this.allowed.get(allowed) ?? [];
    for (const entry of Array.isArray(value) ? value : [value]) {
      if (!permitted.some((candidate) => candidate === entry)) throw new RunStop("not_allowed_copy", interleave(texts.not_allowed_copy, [JSON.stringify(entry), input.ref]));
    }
    return value;
  }

  private sameRecord(anchorRef: string, recordMember: string, item?: RunItem): Resolved {
    const found = this.anchorRecords(anchorRef, item);
    const anchor = this.input(anchorRef);
    const stepKey = anchor?.binding?.kind === "set" ? anchor.binding.step : anchor?.binding?.kind === "select" ? anchor.binding.step : anchorRef;
    const records = this.step(stepKey)?.source?.records;
    if (found === undefined || records === undefined) return undefined;
    const values = found.records.map((record) => memberValue(record, records, recordMember));
    return found.many ? values : values[0];
  }

  private handedOver(input: PlanInput, producer: string, returns: string, state: JobState | undefined, item?: RunItem): Resolved {
    const result = item?.steps.get(producer);
    if (result === undefined || !(result.outcome === "completed" || result.outcome === "accepted" && state !== undefined)) throw new Waiting(producer);
    return this.extract(input, producer, returns, result);
  }

  private extract(input: PlanInput, producer: string, returns: string, result: StepResult): Resolved {
    const at = returns.indexOf(addresses.separator);
    const section = returns.slice(0, at);
    const path = returns.slice(at + addresses.separator.length);
    let value: unknown;
    if (section === addresses.response_section) value = readPath(result.body, path.split(addresses.member_separator));
    else value = this.locationValue(result.headers?.[path.toLowerCase()], this.step(input.step)?.operation ?? "", input.member);
    if (value === undefined || value === null) throw new RunStop("handed_value_missing", interleave(texts.handed_value_missing, [input.ref, producer]));
    return value;
  }

  private locationValue(location: string | undefined, operation: string, memberAddress: string): unknown {
    if (location === undefined) return undefined;
    const consumer = this.deps.corpus.operation(operation);
    if (consumer === undefined) return undefined;
    let pathname: string;
    try { pathname = new URL(location, limits.location_base).pathname; } catch { return undefined; }
    const templateSegments = consumer.path.split(pathSeparator).filter((segment) => segment.length > 0);
    const actual = pathname.split(pathSeparator).filter((segment) => segment.length > 0);
    if (actual.length < templateSegments.length) return undefined;
    const tail = actual.slice(actual.length - templateSegments.length);
    const wanted = memberName(memberAddress);
    let captured: string | undefined;
    for (const [index, segment] of templateSegments.entries()) {
      const name = placeholder.exec(segment)?.[1];
      if (name === undefined) { if (segment !== tail[index]) return undefined; continue; }
      if (name === wanted) captured = decodeURIComponent(tail[index]!);
    }
    return captured;
  }

  private memberValues(stepKey: string, item?: RunItem): MemberValue[] {
    const entries: MemberValue[] = [];
    for (const input of this.plan.inputs) {
      if (input.step !== stepKey) continue;
      const value = this.resolveBinding(input, input.binding, item);
      if (value !== undefined) entries.push({ member: input.member, value });
    }
    return entries;
  }

  private async resolveStep(step: PlanStep): Promise<void> {
    const source = step.source;
    if (source === undefined) return;
    const served = step.serves === undefined ? undefined : this.input(step.serves);
    const binding = served?.binding;
    if (binding?.kind === "select" && binding.token !== undefined) {
      const token = this.token(binding.token, step.key, step.operation);
      this.run.selections.set(step.key, { records: [token.record], identities: [token.value], names: [token.name], read: { records: [], complete: true, first_page_only: false, pages: 0 } });
      return;
    }
    if (step.role === "condition" && step.condition_match?.token !== undefined) {
      const token = this.token(step.condition_match.token, step.key, step.operation);
      this.run.selections.set(step.key, { records: [token.record], identities: [token.value], names: [token.name], read: { records: [], complete: true, first_page_only: false, pages: 0 } });
      return;
    }
    const perRecord = this.plan.inputs.some((input) => input.step === step.key && input.binding?.kind === "record_member");
    if (step.role === "condition" && perRecord) return;
    let entries: MemberValue[];
    try { entries = this.memberValues(step.key); }
    catch (error) {
      if (error instanceof Waiting) throw new RunStop("lookup_after_write", step.key);
      throw error;
    }
    const values = assemble(entries, await this.slots(step.operation));
    const read = await this.readList(step.operation, source.records, source.paging, values);
    this.run.lookups.set(step.key, read);
    if (step.role === "selection") { this.run.selections.set(step.key, await this.select(step, source, read)); return; }
    const specs = binding?.kind === "each" ? binding.elements : step.role === "condition" ? (step.condition_match === undefined ? [] : [step.condition_match]) : binding?.kind === "select" ? [binding] : [];
    const consumerMember = served === undefined ? undefined : this.memberDocument(served);
    const narrow = await this.narrowing(source);
    const constraints = this.constraints(step, source);
    const selected: unknown[] = [];
    for (const spec of specs) {
      if (spec.token !== undefined) { selected.push(this.token(spec.token, step.key, step.operation).record); continue; }
      const candidates = lookupCandidates(read.records, source, spec, narrow, constraints, consumerMember?.meanings);
      if (candidates.length !== 1 || !read.complete) throw this.matchQuestion(step, source, read, candidates, spec);
      selected.push(candidates[0]);
    }
    if (binding?.kind === "each" && consumerMember?.many !== undefined) this.checkElements(served!, consumerMember.many, source, selected, this.splittable(served!));
    this.run.selections.set(step.key, {
      records: selected, identities: selected.map((record) => memberValue(record, source.records, source.identity) as JsonValue),
      names: selected.map((record) => recordName(record, source)), read,
    });
  }

  private splittable(input: PlanInput): boolean {
    const goals = this.goals();
    return this.plan.set === undefined && goals.length === 1 && goals[0]!.key === input.step;
  }

  private checkElements(input: PlanInput, many: ManyInput, source: IdentitySource, selected: readonly unknown[], split: boolean): void {
    for (const requirement of many.requires ?? []) {
      const refused = selected.filter((record) => !requirement.values.some((value) => value === memberValue(record, source.records, requirement.member)));
      if (refused.length) throw new RunStop("element_requirement", interleave(texts.element_requirement, [shortMember(source.records, requirement.member), JSON.stringify(requirement.values), refused.map((record) => recordName(record, source)).join(texts.list_separator)]));
    }
    if (many.max_items === undefined || split) return;
    const shared = this.sharedCount(input.step, many);
    if (selected.length + shared > many.max_items) throw new RunStop("element_limit", interleave(texts.element_limit, [String(many.max_items), [input.member, ...many.max_items_shared_with ?? []].join(texts.list_separator), String(selected.length + shared)]));
  }

  private sharedCount(stepKey: string, many: ManyInput, item?: RunItem): number {
    return (many.max_items_shared_with ?? []).reduce((count, other) => {
      const otherInput = this.input(stepKey + refSeparator + other);
      if (otherInput === undefined || otherInput.binding?.kind === "each" && !this.run.selections.has(otherInput.ref)) return count;
      const value = this.resolveBinding(otherInput, otherInput.binding, item);
      return count + (Array.isArray(value) ? value.length : value === undefined ? 0 : 1);
    }, 0);
  }

  private memberDocument(input: PlanInput) {
    const operation = this.step(input.step)?.operation;
    const loaded = operation === undefined ? undefined : this.deps.corpus.valueSource(operation);
    return isLoaded(loaded) ? loaded.document.members.find((member) => member.member === input.member) : undefined;
  }

  private async narrowing(source: IdentitySource): Promise<Map<string, readonly JsonValue[]>> {
    const narrow = new Map<string, readonly JsonValue[]>();
    for (const entry of source.select_by ?? []) narrow.set(entry.member, await this.deps.corpus.enumValues(entry.enum_ref));
    return narrow;
  }

  private constraints(step: PlanStep, source: IdentitySource): { member: string; value: unknown }[] {
    const consumer = step.serves === undefined ? undefined : this.input(step.serves)?.step;
    if (consumer === undefined) return [];
    return (source.match ?? []).map((entry) => {
      const target = this.input(consumer + refSeparator + entry.equals);
      return { member: entry.record_member, value: target === undefined ? undefined : this.resolveBinding(target, target.binding) };
    });
  }

  private matchQuestion(step: PlanStep, source: IdentitySource, read: ListRead, candidates: readonly unknown[], spec: { readonly match?: Readonly<Record<string, JsonValue>>; readonly id?: string }): RunStop {
    const label = source.collection;
    const given = JSON.stringify(spec.match ?? spec.id ?? null);
    const qualification = (read.first_page_only ? texts.first_page_only : "") + (source.scope === "caller" && candidates.length === 0 ? texts.caller_scope : "");
    if (!read.complete && !read.first_page_only) return new RunStop("list_incomplete", interleave(texts.list_incomplete, [label, String(read.pages)]));
    const show = this.showMembers(step, source);
    const everything = candidates.length === 0 && read.complete && read.records.length <= limits.max_candidates;
    const offered = everything ? read.records : candidates;
    const unlisted = offered.length > limits.max_candidates || candidates.length === 0 && !everything && read.records.length > 0;
    const listed = offered.slice(0, limits.max_candidates).map((record) => ({
      token: this.deps.store.token({ kind: "record", operation: step.operation, value: memberValue(record, source.records, source.identity) as JsonValue, record, name: recordName(record, source) }, this.owner()),
      name: recordName(record, source), show: recordShow(record, source.records, show),
    }));
    const ref = step.serves ?? step.key;
    const more = unlisted ? interleave(texts.not_listed, [String(read.records.length), step.key]) : everything && listed.length ? texts.all_listed : "";
    const ask = interleave(candidates.length === 0 ? texts.zero_match : candidates.length === 1 ? texts.single_unconfirmed : texts.several_match, [label, given, qualification]) + more;
    const consumer = step.serves === undefined ? undefined : this.input(step.serves);
    const needing = consumer === undefined ? undefined : this.step(consumer.step);
    const why = needing === undefined ? interleave(texts.why_step, [step.key]) : interleave(planningConfig.texts.why_goal, [needing.operation, needing.name]);
    return new RunStop(candidates.length === 0 ? "no_match" : "several_matches", ask, {
      ref, kind: "identity", ask, why,
      answer_forms: {
        token: listed.length > 0, match: source.match_on.map((member) => shortMember(source.records, member)), records_read: read.records.length, list_complete: read.complete,
        ...(listed.length ? { candidates: listed as unknown as JsonValue, candidate_count: offered.length, candidates_are: everything ? texts.candidates_all : texts.candidates_matching } : {}),
      },
    });
  }

  private showMembers(step: PlanStep, source: IdentitySource): readonly string[] {
    return step.list?.show ?? (source.name === null ? [source.identity] : [source.name]);
  }

  private async select(step: PlanStep, source: IdentitySource, read: ListRead): Promise<Selection> {
    const setInput = this.input(step.key);
    const where: readonly SetCondition[] = setInput?.binding?.kind === "set" ? setInput.binding.where : [];
    if (!read.complete) throw new RunStop("list_incomplete", interleave(texts.list_incomplete, [source.collection, String(read.pages)]));
    const resolved = new Map<string, JsonValue>();
    for (const condition of where) {
      if (condition.token !== undefined && condition.resource_step !== undefined) { resolved.set(condition.resource_step, this.token(condition.token, condition.ref).value); continue; }
      if (condition.resource_step === undefined) continue;
      const selection = this.run.selections.get(condition.resource_step);
      if (selection !== undefined) resolved.set(condition.resource_step, selection.identities[0]!);
    }
    let records = read.records.filter((record) => where.every((condition) => {
      if (condition.resource_step !== undefined && !resolved.has(condition.resource_step)) return true;
      return satisfies(record, source.records, condition, resolved);
    }));
    for (const condition of where.filter((entry) => entry.resource_step !== undefined && !resolved.has(entry.resource_step))) {
      records = await this.perRecordCondition(source, records, condition);
    }
    const member = setInput === undefined ? undefined : this.memberDocument(setInput);
    const selectedBy = where.map((condition) => condition.member);
    let excluded: Selection["excluded"];
    for (const requirement of member?.many?.requires ?? []) {
      const keep = records.filter((record) => requirement.values.some((value) => value === memberValue(record, source.records, requirement.member)));
      const dropped = records.filter((record) => !keep.includes(record));
      if (dropped.length) excluded = { member: shortMember(source.records, requirement.member), values: requirement.values, names: dropped.map((record) => recordName(record, source, selectedBy)) };
      records = keep;
    }
    if (records.length === 0) {
      this.run.selections.set(step.key, { records, identities: [], names: [], read });
      throw new RunStop("empty_set", interleave(texts.empty_set, [source.collection]) + (source.scope === "caller" ? texts.caller_scope : ""));
    }
    return {
      records, identities: records.map((record) => memberValue(record, source.records, source.identity) as JsonValue),
      names: records.map((record) => recordName(record, source, selectedBy)), read, ...(excluded === undefined ? {} : { excluded }),
    };
  }

  private async perRecordCondition(source: IdentitySource, records: readonly unknown[], condition: SetCondition): Promise<unknown[]> {
    const step = this.step(condition.resource_step!);
    const resource = step?.source;
    if (step === undefined || resource === undefined) return [...records];
    const bound = this.plan.inputs.filter((input) => input.step === step.key);
    const kept: unknown[] = [];
    for (const record of records) {
      const entries: MemberValue[] = [];
      for (const input of bound) {
        const value = input.binding?.kind === "record_member" ? memberValue(record, source.records, input.binding.member) : this.resolveBinding(input, input.binding);
        if (value !== undefined) entries.push({ member: input.member, value });
      }
      const read = await this.readList(step.operation, resource.records, resource.paging, assemble(entries, await this.slots(step.operation)));
      const spec = step.condition_match ?? {};
      const candidates = lookupCandidates(read.records, resource, spec, await this.narrowing(resource), []);
      if (candidates.length === 0 && !read.complete) throw new RunStop("list_incomplete", interleave(texts.list_incomplete, [resource.collection, String(read.pages)]));
      if (candidates.length === 0) continue;
      if (candidates.length > 1 || !read.complete) {
        throw new RunStop("record_condition_ambiguous", interleave(texts.record_condition_ambiguous, [recordName(record, source), resource.collection, candidates.map((candidate) => recordName(candidate, resource)).join(texts.list_separator)]));
      }
      const target = memberValue(candidates[0], resource.records, resource.identity);
      if (equalValue(memberValue(record, source.records, condition.member), target)) kept.push(record);
    }
    return kept;
  }

  private batches(fills: string, selection: Selection, size: number): RunItem[] {
    const items: RunItem[] = [];
    for (let start = 0, index = 0; start < selection.records.length; start += size, index += 1) {
      const names = selection.names.slice(start, start + size);
      items.push({ index, name: names.join(texts.list_separator), batch: { records: selection.records.slice(start, start + size), identities: selection.identities.slice(start, start + size), names }, batch_for: fills, steps: new Map() });
    }
    return items;
  }

  private namedItems(): RunItem[] {
    const single: RunItem[] = [{ index: 0, name: "", steps: new Map() }];
    const goal = this.goals()[0];
    if (goal === undefined || this.goals().length !== 1) return single;
    const over: { readonly input: PlanInput; readonly selection: Selection; readonly size: number }[] = [];
    for (const input of this.plan.inputs) {
      if (input.step !== goal.key || input.binding?.kind !== "each") continue;
      const many = this.memberDocument(input)?.many;
      const selection = this.run.selections.get(input.ref);
      if (many?.max_items === undefined || selection === undefined) continue;
      const shared = this.sharedCount(goal.key, many);
      if (selection.records.length + shared <= many.max_items) continue;
      if (many.max_items - shared < 1) throw new RunStop("element_limit", interleave(texts.shared_limit_reached, [String(many.max_items)]));
      over.push({ input, selection, size: many.max_items - shared });
    }
    if (over.length === 0) return single;
    if (over.length > 1) throw new RunStop("element_limit", interleave(texts.element_limit, [String(over[0]!.size), over.map((entry) => entry.input.member).join(texts.list_separator), String(over.reduce((count, entry) => count + entry.selection.records.length, 0))]));
    const [entry] = over;
    if (goal.effect === "write" && entry!.selection.records.length > limits.max_set_size) throw new RunStop("set_too_large", interleave(texts.set_too_large, [String(entry!.selection.records.length), String(limits.max_set_size)]));
    return this.batches(entry!.input.ref, entry!.selection, entry!.size);
  }

  private async buildItems(): Promise<RunItem[]> {
    const set = this.plan.set;
    if (set === undefined) return this.namedItems();
    const selection = this.run.selections.get(set.ref);
    const step = this.step(set.ref);
    if (selection === undefined || step?.source === undefined) return [{ index: 0, name: "", steps: new Map() }];
    const writes = this.plan.steps.some((candidate) => candidate.role === "goal" && candidate.effect === "write");
    if (writes && selection.records.length > limits.max_set_size) throw new RunStop("set_too_large", interleave(texts.set_too_large, [String(selection.records.length), String(limits.max_set_size)]));
    if (!set.fills) {
      return selection.records.map((record, index) => ({ index, name: selection.names[index] ?? "", record, identity: selection.identities[index]!, steps: new Map() }));
    }
    const input = this.input(set.ref);
    const member = input === undefined ? undefined : this.memberDocument(input);
    const shared = member?.many === undefined ? 0 : this.sharedCount(set.step, member.many);
    if (member?.many?.max_items !== undefined && member.many.max_items - shared < 1) throw new RunStop("element_limit", interleave(texts.shared_limit_reached, [String(member.many.max_items)]));
    const size = member?.many?.max_items === undefined ? selection.records.length : member.many.max_items - shared;
    return this.batches(set.ref, selection, size);
  }

  private goals(): PlanStep[] {
    return this.plan.steps.filter((step) => step.role === "goal");
  }

  private async walk(): Promise<void> {
    const goals = this.goals();
    const items = this.run.items!;
    const pending: PendingWrite[] = [];
    let stalled = false;
    for (const item of items) {
      for (const [position, goal] of goals.entries()) {
        const current = item.steps.get(goal.key);
        if (current?.outcome === "completed") continue;
        const earlier = goals.slice(0, position).map((step) => item.steps.get(step.key));
        if (earlier.some((result) => result === undefined || result.outcome !== "completed" && result.outcome !== "awaiting_confirmation" && !(result.outcome === "accepted" && this.tracked(goal)))) { stalled = true; break; }
        const conditional = goals.slice(0, position).find((step) => item.steps.get(step.key)?.outcome === "awaiting_confirmation");
        if (current?.outcome === "in_progress" && current.continuation !== undefined) {
          const outcome = await this.deps.invoker.resume(current.continuation, this.context, this.signal, { project: this.run.projection });
          this.record(item, goal, outcome);
          if (outcome.continuation === undefined && goal.effect === "read") this.deps.invoker.release(current.continuation.composed);
          if (outcome.status !== "completed") return this.halt(item, goal, outcome);
          continue;
        }
        let entries: MemberValue[];
        try { entries = this.memberValues(goal.key, item); }
        catch (error) {
          if (error instanceof Waiting) { stalled = true; break; }
          throw error;
        }
        const values = assemble(entries, await this.slots(goal.operation));
        if (goal.effect === "read") {
          if (conditional !== undefined) { stalled = true; break; }
          const list = this.tracked(goal) ? undefined : this.ownList(goal.operation);
          let read: ListRead | undefined;
          try { read = list === undefined ? undefined : await this.readList(goal.operation, list.records, list.paging, values); }
          catch (error) {
            if (error instanceof RunStop && error.outcome !== undefined) this.record(item, goal, error.outcome);
            throw error;
          }
          const shown = read === undefined ? undefined : read.records.map((record) => selectedRecord(record, list!.records, this.selected()));
          const outcome = read === undefined ? await this.trackedRead(goal, item, values) : this.listOutcome(read, shown!);
          this.record(item, goal, outcome);
          if (read !== undefined) { const result = item.steps.get(goal.key)!; result.records = shown!; result.list_complete = read.complete; }
          if (outcome.status !== "completed") return this.halt(item, goal, outcome);
          continue;
        }
        const key = goal.key + refSeparator + String(item.index);
        const confirmed = this.run.confirmed.get(key);
        if (confirmed !== undefined) {
          if (conditional !== undefined) { stalled = true; break; }
          await this.throttle();
          const outcome = await this.deps.invoker.send(confirmed.composed, this.context, this.signal, { project: this.run.projection });
          this.run.sent = true;
          this.run.confirmed.delete(key);
          this.deps.invoker.release(confirmed.composed);
          if (outcome.retry_after_ms !== undefined) this.nextWriteAt = this.now() + Math.min(outcome.retry_after_ms, limits.throttle_max_wait_ms);
          this.record(item, goal, outcome);
          if (outcome.status === "accepted" && this.trackedBy(goal) !== undefined) continue;
          if (outcome.status !== "completed") return this.halt(item, goal, outcome);
          continue;
        }
        const composed = await this.compose(goal.operation, values);
        if (this.deps.invoker.uncertain(composed, this.context)) {
          this.deps.invoker.release(composed);
          throw new RunStop("uncertain_earlier", uncertainMessage);
        }
        pending.push({ step: goal.key, item: item.index, composed, ...(conditional === undefined ? {} : { after: conditional.key }) });
        item.steps.set(goal.key, { outcome: "awaiting_confirmation" });
      }
      if (this.now() > this.deadline && pending.length === 0 && items.some((other) => other.index > item.index)) throw new RunStop("paused", texts.budget_pause);
    }
    if (pending.length) { this.confirm(pending); return; }
    const done = items.every((item) => goals.every((goal) => item.steps.get(goal.key)?.outcome === "completed"));
    this.run.status = done ? "completed" : "stopped";
    if (!done && stalled) this.run.stop = { reason: "stalled", detail: texts.not_sent };
  }

  private ownList(operation: string): ListEntry | undefined {
    const loaded = this.deps.corpus.valueSource(operation);
    const lists = isLoaded(loaded) ? loaded.document.lists ?? [] : [];
    return lists.length === 1 ? lists[0] : undefined;
  }

  private selected(): readonly string[] {
    const select = this.run.projection.select;
    return Array.isArray(select) ? select.filter((path): path is string => typeof path === "string") : [];
  }

  private listOutcome(read: ListRead, records: readonly unknown[]): InvocationOutcome {
    const shown = typeof this.run.projection.max_items === "number" ? this.run.projection.max_items : limits.read_default_limit;
    return { status: "completed", sent: true, complete: read.complete, result: { records: records.slice(0, shown) as JsonValue, total: read.records.length, list_complete: read.complete, ...(read.first_page_only ? { first_page_only: true } : {}) } };
  }

  private tracked(goal: PlanStep): boolean {
    return this.plan.inputs.some((input) => input.step === goal.key && input.binding?.kind === "hand_over" && input.binding.state !== undefined);
  }

  private trackedBy(producer: PlanStep): PlanStep | undefined {
    const consumer = this.plan.inputs.find((input) => input.binding?.kind === "hand_over" && input.binding.step === producer.key && input.binding.state !== undefined);
    return consumer === undefined ? undefined : this.step(consumer.step);
  }

  private async trackedRead(goal: PlanStep, item: RunItem, values: Record<string, unknown>): Promise<InvocationOutcome> {
    const tracking = this.plan.inputs.find((input) => input.step === goal.key && input.binding?.kind === "hand_over" && input.binding.state !== undefined && item.steps.get(input.binding.step)?.outcome === "accepted");
    const state = tracking?.binding?.kind === "hand_over" ? tracking.binding.state : undefined;
    if (tracking === undefined || state === undefined || tracking.binding?.kind !== "hand_over") return this.read(goal.operation, values, true);
    const producer = tracking.binding.step;
    const poll = state.operation === goal.operation ? values : await this.stateValues(state, producer, item);
    for (let count = 0; count < limits.state_poll_max; count += 1) {
      const outcome = await this.read(state.operation, poll, state.operation === goal.operation);
      if (outcome.status !== "completed") return outcome;
      const value = readPath(outcome.body, state.member.slice(state.member.indexOf(addresses.separator) + addresses.separator.length).split(addresses.member_separator));
      if (state.succeeded.some((entry) => entry === value)) {
        const result = item.steps.get(producer);
        if (result !== undefined) result.outcome = "completed";
        return state.operation === goal.operation ? outcome : this.read(goal.operation, values, true);
      }
      if (state.failed.some((entry) => entry === value)) return { status: "failed", sent: true, error: { detail: interleave(texts.state_failed, [JSON.stringify(value)]) } };
      if (!state.pending.some((entry) => entry === value)) throw new RunStop("state_undetermined", interleave(texts.state_undetermined, [JSON.stringify(value)]));
      if (this.now() + limits.state_poll_delay_ms > this.deadline) throw new RunStop("paused", texts.budget_pause);
      await this.sleep(limits.state_poll_delay_ms, this.signal);
    }
    throw new RunStop("paused", texts.budget_pause);
  }

  private async stateValues(state: JobState, producer: string, item: RunItem): Promise<Record<string, unknown>> {
    const result = item.steps.get(producer);
    const sent = this.memberValues(producer, item);
    const entries: MemberValue[] = [];
    for (const binding of state.context) {
      const at = binding.from_producer.indexOf(addresses.separator);
      const section = binding.from_producer.slice(0, at);
      const path = binding.from_producer.slice(at + addresses.separator.length);
      let value: unknown;
      if (section === addresses.response_section) value = readPath(result?.body, path.split(addresses.member_separator));
      else if (section === addresses.header_section) value = this.locationValue(result?.headers?.[path.toLowerCase()], state.operation, binding.input);
      else value = sent.find((entry) => entry.member === binding.from_producer)?.value;
      if (value === undefined || value === null) throw new RunStop("state_inputs_unbound", interleave(texts.state_inputs_unbound, [producer, state.operation]));
      entries.push({ member: binding.input, value });
    }
    return assemble(entries, await this.slots(state.operation));
  }

  private async throttle(): Promise<void> {
    const wait = this.nextWriteAt - this.now();
    if (wait <= 0) return;
    this.run.notes.push(interleave(texts.throttled_pause, [String(wait)]));
    if (this.now() + wait > this.deadline) throw new RunStop("paused", interleave(texts.throttled_pause, [String(wait)]));
    await this.sleep(wait, this.signal);
  }

  private record(item: RunItem, goal: PlanStep, outcome: InvocationOutcome): void {
    const note = outcome.status === "uncertain" ? texts.uncertain : outcome.status === "accepted" ? texts.accepted : undefined;
    item.steps.set(goal.key, {
      outcome: outcome.status,
      ...(outcome.http_status === undefined ? {} : { http_status: outcome.http_status }),
      ...(outcome.body === undefined ? {} : { body: outcome.body }),
      ...(outcome.headers === undefined ? {} : { headers: outcome.headers }),
      ...(outcome.result === undefined ? {} : { result: outcome.result }),
      ...(outcome.error === undefined ? {} : { error: outcome.error }),
      ...(outcome.continuation === undefined ? {} : { continuation: outcome.continuation }),
      ...(note === undefined ? {} : { note }),
    });
    if (outcome.status === "accepted") this.handleTokens(item, goal);
  }

  private handleTokens(item: RunItem, goal: PlanStep): void {
    const result = item.steps.get(goal.key);
    if (result === undefined) return;
    const tokens: JsonObject = {};
    for (const input of this.plan.inputs) {
      if (input.binding?.kind !== "hand_over" || input.binding.step !== goal.key) continue;
      try {
        const value = this.extract(input, goal.key, input.binding.returns, result);
        tokens[input.ref] = this.deps.store.token({ kind: "handle", operation: goal.operation, value: value as JsonValue, name: String(value) }, this.owner());
      } catch { continue; }
    }
    for (const followUp of this.plan.follow_ups) {
      if (followUp.step !== goal.key) continue;
      for (const binding of followUp.result_context) {
        const at = binding.from_producer.indexOf(addresses.separator);
        const section = binding.from_producer.slice(0, at);
        const path = binding.from_producer.slice(at + addresses.separator.length);
        const value = section === addresses.response_section ? readPath(result.body, path.split(addresses.member_separator))
          : section === addresses.header_section ? this.locationValue(result.headers?.[path.toLowerCase()], followUp.result_operation, binding.input) : undefined;
        if (value === undefined || value === null) continue;
        tokens[followUp.result_operation + refSeparator + binding.input] = this.deps.store.token({ kind: "handle", operation: goal.operation, value: value as JsonValue, name: String(value) }, this.owner());
      }
    }
    if (Object.keys(tokens).length) result.handle_tokens = tokens;
  }

  private halt(item: RunItem, goal: PlanStep, outcome: InvocationOutcome): void {
    if (outcome.status === "in_progress" && (outcome.continuation !== undefined || goal.effect === "read")) {
      this.run.status = "paused";
      this.run.stop = { reason: outcome.status, detail: goal.key };
      return;
    }
    this.run.status = outcome.status === "failed" || outcome.status === "refused" ? "failed" : "stopped";
    this.run.stop = { reason: outcome.status, detail: interleave(texts.step_item, [goal.key, item.name]) };
    for (const write of this.run.confirmed.values()) this.deps.invoker.release(write.composed);
    this.run.confirmed.clear();
    for (const other of this.run.items ?? []) for (const result of other.steps.values()) if (result.outcome === "awaiting_confirmation") { result.outcome = "not_sent"; result.note = texts.not_sent; }
  }

  private confirm(pending: readonly PendingWrite[]): void {
    const digest = digestHex(JSON.stringify([this.run.id, this.run.owner, this.run.plan.plan_sha256, pending.map((write) => [write.step, write.item, write.composed.sha256, write.after ?? null])]));
    this.run.confirmation = { digest, expires: this.now() + limits.confirmation_ttl_ms, writes: pending };
    this.run.status = "needs_confirmation";
  }
}

export function createRunner(deps: RunnerDependencies): Runner {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? defaultSleep;
  async function plan(request: JsonObject): Promise<{ readonly plan: Plan; readonly request: ReturnType<typeof parsePlanRequest> }> {
    const parsed = parsePlanRequest({ goal: request.goal, ...(request.answers === undefined ? {} : { answers: request.answers }) });
    return { plan: await buildPlan(deps.corpus, parsed), request: parsed };
  }
  async function advance(run: RunState, context: InvocationContext, signal: AbortSignal): Promise<JsonObject> {
    if (run.busy) refuse(errors.run_busy);
    run.busy = true;
    try { await new Execution(deps, run, context, signal, now, sleep).advance(); }
    finally { run.busy = false; }
    return runView(run, deps, now());
  }
  return Object.freeze({
    async handle(request: JsonObject, context: InvocationContext, signal: AbortSignal): Promise<JsonObject> {
      const owner = ownerKey(context);
      if (typeof request.run_id !== "string") {
        if (typeof request.plan_sha256 !== "string" || request.goal === undefined) refuse(errors.request_invalid);
        const computed = await plan(request);
        if (computed.plan.plan_sha256 !== request.plan_sha256) refuse(errors.plan_changed);
        if (!computed.plan.runnable) refuse(errors.not_runnable);
        const projection: Record<string, unknown> = {};
        for (const key of projectionKeys) if (request[key] !== undefined) projection[key] = request[key];
        const run = deps.store.create(owner, (id) => ({
          id, owner, request: computed.request, plan: computed.plan, projection, expires: now() + limits.run_ttl_ms, status: "paused", busy: false,
          reads: new Map(), selections: new Map(), lookups: new Map(), confirmed: new Map(), questions: [], notes: [], sent: false,
        }));
        return advance(run, context, signal);
      }
      const run = deps.store.run(request.run_id, owner);
      if (run === undefined) refuse(errors.run_unknown);
      const modes = runModes.filter((key) => request[key] !== undefined);
      if (modes.length !== 1) refuse(errors.request_invalid);
      if (request.read !== undefined) return runView(run, deps, now(), request.read);
      if (run.busy) refuse(errors.run_busy);
      if (request.answers !== undefined) {
        if (run.sent) refuse(errors.answers_after_writes);
        if (!isObject(request.answers)) refuse(errors.request_invalid);
        const merged: Record<string, unknown> = { ...run.request.answers as unknown as Record<string, unknown>, ...request.answers };
        const computed = await plan({ goal: run.request.goal as unknown as JsonValue, answers: merged as JsonObject });
        run.request = computed.request;
        run.plan = computed.plan;
        run.selections = new Map();
        delete run.items;
        delete run.confirmation;
        run.confirmed.clear();
        if (!computed.plan.runnable) {
          run.status = "needs_answer";
          run.questions = [...computed.plan.questions];
          return runView(run, deps, now());
        }
        return advance(run, context, signal);
      }
      if (request.confirm !== undefined) {
        const confirmation = run.confirmation;
        if (run.status !== "needs_confirmation" || confirmation === undefined || confirmation.digest !== request.confirm || confirmation.expires <= now()) refuse(errors.confirm_mismatch);
        for (const write of confirmation.writes) run.confirmed.set(write.step + refSeparator + String(write.item), write);
        delete run.confirmation;
        return advance(run, context, signal);
      }
      if (run.status !== "paused") throw new ApiOperationsError(errors.not_waiting.code, interleave(errors.not_waiting.parts, [run.status]));
      return advance(run, context, signal);
    },
  });
}

export type { Answer };
