import { setTimeout as wait } from "node:timers/promises";
import { ApiOperationsError, KEYS, WorkRegistry, catalogConfig, compareModes, digestHex, executionConfig, interleave, isIdentitySource, isLoaded, isObject, memberName, ownerKey, pattern, readPath, recordMemberPath, requestAddress, resolveSelect, runningDigest, selectedRecord, shared, shortMember, slotKeyOf, slotKeysWithin, sourcesConfig, type ComposedInvocation, type ContentCarry, type FileSet, type IdentitySource, type InvocationContext, type InvocationOutcome, type InvocationStatus, type JobState, type JsonObject, type JsonValue, type KinRead, type ListEntry, type LocalFile, type ManyInput, type OperationInvoker, type Paging, type ReadStop, type RecordRequirement } from "@spotultra/server-core";
import { absentOnly, bindings, buildPlan, provenances, readerKinds, repeatsPerRecord, roles, states, valueKinds, excludesValues, fragmentSays, goalsBefore, normalized, readable, typedMatch, parsePlanRequest, type Answer, type Binding, type Plan, type PlanInput, type PlanningCorpus, type PlanningForm, type PlanStep, type Question, type SetCondition } from "../planning/index.js";
import type { UnlistedProbe } from "../planning/index.js";
import { listScopes, pagingModes } from "./codes.js";
import { runsConfig } from "./config.js";
import { type Narrowing, recordShow, carried, convertedSays, equalValue, excludedSays, goneSays, kinComplete, unreadableSays, lookupCandidates, memberValue, memberValues, recordName, recordsOf, satisfies, shownRecords } from "./match.js";
import { type RunStore } from "./store.js";
import { expiresAt, type ProgressLine, type RunDisk, type RunRecord, type SavedRun } from "./disk.js";
import { replay, settledResult, type Replayed } from "./replay.js";
import type { ChildMatchProgress, Excluded, FileRun, KinFailure, KinReport, ListRead, NestedSelectionProgress, OffsetReadProgress, OwnRead, Parent, OuterRecord, OutsideList, PendingWrite, ProbeRead, RecordConditionProgress, RecordOrigin, RecordRun, RecordToken, Returned, ReviewedStage, ReviewedWrite, RunItem, RunState, Selection, StepResult, Withheld } from "./types.js";
import { assemble, FileReference, splitFiles, type MemberValue } from "./values.js";
import { filesIn, runView } from "./view.js";
import { planningConfig } from "../planning/config.js";

const { codes, disk, errors, limits, members, texts } = runsConfig;
const { addresses } = sourcesConfig;
const placeholder = pattern(limits.placeholder);
const messageEnd = pattern(limits.message_end);
const statuses = codes.statuses;
const outcomes = codes.outcomes;
const stops = codes.stop_reasons;
const phases = codes.phases;
const tokenKinds = codes.token_kinds;
const errorMembers = members.error;
const invoked = executionConfig.invoke.statuses;
const effects = catalogConfig.effects;
const argumentNames = executionConfig.arguments;
const headerNames = shared.http.headers;
const requestNames = planningConfig.answers.request;

type StopReason = (typeof stops)[keyof typeof stops] | InvocationOutcome["status"] | typeof limits.cancelled_reason | typeof limits.paused_reason;

const toolArguments = planningConfig.arguments;
const modeNames = toolArguments.modes;
const runModes: readonly string[] = [requestNames.answers, ...Object.values(modeNames)];
const running = limits.running_status;
const ended: readonly string[] = [statuses.completed, statuses.failed, statuses.stopped];
const followed = invoked.in_progress;
const signInCodes: readonly string[] = [executionConfig.codes.delegated_identity_unavailable];
const pausing: readonly string[] = [limits.paused_reason, ...signInCodes];
const unfitted: readonly string[] = [bindings.value, bindings.file, bindings.files];
const limitNote = interleave(texts.not_sent_limit, [String(limits.skip_failures.max_consecutive)]);
const formatNames: Readonly<Record<string, string>> = texts.format_names;
const formatName = (format: string | undefined): string => formatNames[format ?? ""] ?? format ?? "";
const projectionKeys: readonly string[] = [argumentNames.select, argumentNames.max_items, argumentNames.max_bytes];
const refSeparator = planningConfig.refs.separator;
const uncertainMessage = executionConfig.invoke.uncertain_message;
const pathSeparator = shared.paths.separator;
const passable: readonly string[] = [invoked.failed, invoked.refused];
const ending: readonly string[] = [invoked.accepted];

class RunStop extends Error {
  constructor(readonly reason: StopReason, readonly detail: string, readonly question?: Question, readonly outcome?: InvocationOutcome, readonly facts?: JsonObject) {
    super(detail);
  }
}

class Cancelled {}

interface Restored {
  readonly restored: boolean;
  readonly status?: RunState["status"];
  readonly stop?: NonNullable<RunState["stop"]>;
}

class Closing {}

class Waiting {
  constructor(readonly step: string) {}
}

class StandIn {
  constructor(readonly member: string) {}
}

type Resolved = unknown;

interface Matching {
  readonly records: readonly unknown[];
  readonly where: readonly SetCondition[];
  readonly undecided: readonly string[];
  readonly excluded?: Selection["excluded"];
}

function refuse(entry: { readonly code: string; readonly message: string }): never {
  throw new ApiOperationsError(entry.code, entry.message);
}

function canonical(value: unknown): string {
  const sort = (item: unknown): unknown => Array.isArray(item) ? item.map(sort) : isObject(item) ? Object.fromEntries(Object.keys(item).sort().map((key) => [key, sort(item[key])])) : item;
  return JSON.stringify(sort(value));
}

function clearStage(stage: ReviewedStage): void {
  delete stage.preparing;
  stage.reviewed = [];
  stage.approved.clear();
  stage.requestCounts.clear();
  stage.digest = "";
  stage.cursor = 0;
  stage.phase = phases.review;
}

function clearFileStage(files: FileRun): void {
  clearStage(files);
  files.fileSample.length = 0;
  files.fileSampleBytes = 0;
  files.batchEnd = 0;
}

function accepted(record: unknown, records: string, requirement: RecordRequirement, taken: boolean): boolean {
  const held = requirement[KEYS.values].some((value) => value === memberValue(record, records, requirement[KEYS.member]));
  return held === taken;
}

function placed(target: Readonly<Record<string, unknown>>, path: readonly string[], value: unknown): Record<string, unknown> {
  const [head, ...rest] = path;
  const inner = target[head!];
  return { ...target, [head!]: rest.length ? placed(isObject(inner) ? inner as Record<string, unknown> : {}, rest, value) : value };
}

function firstLine(message: string): string {
  const line = message.split(pattern(limits.line_break))[0]!.replace(messageEnd, "");
  return line.length > limits.max_message_length ? line.slice(0, limits.max_message_length) + texts.message_cut : line;
}

function chosen(token: RecordToken): Selection {
  return { records: [token.record], identities: [token.value], names: [token.name], read: { records: [], complete: true, first_page_only: false, pages: 0 } };
}

export interface RunnerDependencies {
  readonly corpus: PlanningCorpus;
  readonly invoker: OperationInvoker;
  readonly store: RunStore;
  readonly now?: () => number;
  readonly sleep?: (milliseconds: number, signal?: AbortSignal) => Promise<void>;
  readonly disk?: RunDisk;
}

export interface Runner {
  handle(request: JsonObject, context: InvocationContext, signal: AbortSignal): Promise<JsonObject>;
  idle(): Promise<void>;
  close(): void;
}


async function defaultSleep(milliseconds: number, signal?: AbortSignal): Promise<void> {
  await wait(milliseconds, undefined, signal === undefined ? {} : { signal });
}

class Execution {
  private nextWriteAt = 0;
  private readonly writing: Promise<void>[] = [];
  private rehearsing = false;
  private unrehearsed = false;
  private readonly stoodIn = new Set<string>();
  private readonly allowed = new Map<number, readonly JsonValue[]>();
  private readonly waits = new Map<string, readonly string[]>();
  private readonly forms = new Map<string, PlanningForm>();

  constructor(private readonly deps: RunnerDependencies, private readonly run: RunState, private readonly context: InvocationContext, private readonly signal: AbortSignal, private readonly now: () => number, private readonly sleep: (milliseconds: number, signal?: AbortSignal) => Promise<void>) {}

  private get plan(): Plan {
    return this.run.plan;
  }

  private issue(value: RecordToken): string {
    const key = this.deps.store.token(value, this.owner());
    this.run.tokens.set(key, value);
    if (this.deps.disk !== undefined) this.writing.push(this.deps.disk.tokens(this.run.id, this.run.tokens));
    return key;
  }

  private async written(): Promise<void> {
    const pending = this.writing.splice(0);
    await Promise.all(pending);
  }

  private async settle(item: RunItem, goal: PlanStep): Promise<void> {
    await this.written();
    const result = item.steps.get(goal.key);
    if (this.deps.disk === undefined || result === undefined) return;
    const { continuation: _continuation, ...kept } = result;
    await this.deps.disk.progress(this.run.id, { event: disk.events.settled, ...this.placeOf(item, goal), result: kept });
  }

  private placeOf(item: RunItem, goal: PlanStep): Omit<ProgressLine, "event"> {
    return { item: item.index, name: item.name, ...(item.identity === undefined ? {} : { identity: item.identity }), ...(item === this.run.once ? { once: true } : {}), step: goal.key };
  }

  private unsigned(outcome: InvocationOutcome): boolean {
    return !outcome.sent && signInCodes.includes(String(outcome.error?.[errorMembers.code]));
  }

  private signInPause(outcome: InvocationOutcome): RunStop {
    return new RunStop(String(outcome.error?.[errorMembers.code]), texts.sign_in_paused);
  }

  private interrupted(): RunStop {
    return this.signal.reason instanceof Cancelled ? new RunStop(limits.cancelled_reason, texts.cancelled) : new RunStop(limits.paused_reason, texts.budget_pause);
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

  private runsOnce(key: string): boolean {
    return this.plan.set?.once?.includes(key) === true;
  }

  private held(item: RunItem | undefined, key: string): StepResult | undefined {
    return (this.runsOnce(key) ? this.run.once : item)?.steps.get(key);
  }

  private waited(step: PlanStep): readonly string[] {
    const known = this.waits.get(step.key);
    if (known !== undefined) return known;
    const found = step.role === roles.goal ? [] : goalsBefore(this.plan.steps, step.key);
    this.waits.set(step.key, found);
    return found;
  }

  private async lookedUp(goal: PlanStep, item: RunItem): Promise<boolean> {
    for (const step of this.plan.steps) {
      const waited = this.waited(step);
      if (!waited.length || this.run.selections.has(step.key) || this.input(step.serves ?? "")?.step !== goal.key) continue;
      if (waited.some((key) => this.held(item, key)?.outcome !== invoked.completed)) return false;
      try { await this.resolveStep(step, item); }
      catch (error) {
        if (error instanceof Waiting) return false;
        throw error;
      }
    }
    return true;
  }

  async advance(): Promise<void> {
    this.run.questions = [];
    if (this.run.items === undefined && this.run.nestedSelection === undefined && this.run.childMatches === undefined) { this.run.childReads.clear(); this.run.gone.length = 0; this.run.unreadable.length = 0; }
    delete this.run.stop;
    await this.prepare();
    try {
      await this.resolve();
      const named = this.fileSet();
      if (named !== undefined) { await this.walkFiles(named); return; }
      if (this.run.items === undefined) this.run.items = await this.buildItems();
      if (this.goals().some((goal) => goal.effect === effects.write) && (this.plan.set !== undefined || this.run.items.some((item) => item.batch !== undefined))) {
        await this.walkRecords(this.run.items);
      } else await this.walk();
    } catch (thrown) {
      const error = !(thrown instanceof RunStop) && this.signal.reason instanceof Cancelled ? this.interrupted() : thrown;
      if (!(error instanceof RunStop)) throw error;
      this.halted(error);
    }
  }

  async restore(replayed: Replayed): Promise<Restored> {
    await this.prepare();
    try {
      await this.resolve();
      const named = this.fileSet();
      if (named !== undefined) {
        const files = this.fileStage(named);
        if (files.phase === phases.inventory) await this.inventoryFiles(files, named);
      } else if (this.run.items === undefined) this.run.items = await this.buildItems();
      const items = new Map((this.run.items ?? []).map((item) => [item.index, item]));
      const placed = (line: ProgressLine): RunItem | undefined => {
        if (line.once === true) return this.run.once ??= { index: 0, name: "", steps: new Map() };
        const item = items.get(line.item);
        return item !== undefined && item.name === line.name && canonical(item.identity ?? null) === canonical(line.identity ?? null) ? item : undefined;
      };
      const lines = [...replayed.results.values(), ...replayed.unsettled];
      if (lines.some((line) => placed(line) === undefined)) throw new RunStop(limits.records_changed_reason, texts.records_changed);
      for (const line of replayed.results.values()) {
        const writes = this.step(line.step)?.effect === effects.write;
        const result = settledResult(line);
        if (!writes && result.outcome !== invoked.completed) continue;
        placed(line)!.steps.set(line.step, writes && result.outcome === invoked.in_progress ? { ...result, outcome: invoked.uncertain, note: texts.uncertain } : result);
      }
      for (const line of replayed.unsettled) placed(line)!.steps.set(line.step, { outcome: invoked.uncertain, note: texts.uncertain });
    } catch (error) {
      if (!(error instanceof RunStop)) throw error;
      this.halted(error);
      return { restored: false };
    }
    for (const item of [...this.run.once === undefined ? [] : [this.run.once], ...this.run.items ?? []]) {
      for (const [key, result] of item.steps) {
        if (this.step(key)?.effect !== effects.write) continue;
        const where = item.name.length ? interleave(texts.step_item, [key, item.name]) : key;
        if (result.outcome === invoked.uncertain) return { restored: true, status: statuses.stopped, stop: { reason: limits.uncertain_reason, detail: texts.uncertain_restart } };
        if (passable.includes(result.outcome) && !(this.passed(result) && !this.runsOnce(key))) return { restored: true, status: statuses.failed, stop: { reason: result.outcome, detail: where } };
      }
    }
    return { restored: true };
  }

  private async prepare(): Promise<void> {
    for (const input of this.plan.inputs) {
      if (input.binding?.kind === bindings.same_record && input.binding.allowed !== undefined && !this.allowed.has(input.binding.allowed)) this.allowed.set(input.binding.allowed, await this.deps.corpus.enumValues(input.binding.allowed));
    }
    this.run.picked.clear();
    for (const input of this.plan.inputs) {
      const source = input.binding?.kind === bindings.select && input.binding.token !== undefined ? this.memberDocument(input)?.[KEYS.source] : undefined;
      if (input.binding?.kind !== bindings.select || input.binding.token === undefined || !isIdentitySource(source)) continue;
      const token = this.deps.store.resolve(input.binding.token, this.owner());
      const lists = this.deps.corpus.valueSource(source[KEYS.operation]);
      const list = isLoaded(lists) ? (lists.document[KEYS.lists] ?? []).find((entry) => entry[KEYS.records] === source[KEYS.records]) : undefined;
      if (token !== undefined && token.kind === tokenKinds.record) this.run.picked.set(input.ref, { selection: chosen(token), source, ...(list === undefined ? {} : { list }) });
    }
    for (const step of this.plan.steps) if (!this.forms.has(step.operation)) this.forms.set(step.operation, await this.deps.corpus.form(step.operation));
  }

  private async resolve(): Promise<void> {
    const inner = this.plan.set?.outer === undefined ? undefined : this.plan.set.ref;
    for (const step of this.plan.steps) {
      if (step.role === roles.goal || step.key === inner || this.run.selections.has(step.key) || this.waited(step).length) continue;
      try { await this.resolveStep(step); }
      catch (error) {
        if (!(error instanceof Waiting)) throw error;
      }
    }
  }

  private halted(error: RunStop): void {
    this.run.stop = { reason: error.reason, detail: error.detail, ...(error.facts === undefined ? {} : { facts: error.facts }) };
    if (error.question !== undefined) { this.run.questions = [error.question]; this.run.status = statuses.needs_answer; }
    else this.run.status = pausing.includes(error.reason) ? statuses.paused : statuses.stopped;
    if (this.run.status === statuses.stopped && this.run.fileRun !== undefined) {
      clearFileStage(this.run.fileRun);
      delete this.run.fileRun.inventory;
      this.release(texts.not_sent);
    }
    if (this.run.status === statuses.stopped && this.run.recordRun !== undefined) {
      clearStage(this.run.recordRun);
      this.release(texts.not_sent);
    }
    if (this.run.status === statuses.stopped) {
      delete this.run.nestedSelection;
      delete this.run.childMatches;
      delete this.run.recordConditions;
      delete this.run.offsetReads;
    }
  }

  private async compose(operation: string, values: Readonly<Record<string, unknown>>, record = "", reviewKey?: string, expectedFile?: LocalFile): Promise<ComposedInvocation> {
    const entry = this.deps.corpus.operation(operation)!;
    const stage = reviewKey === undefined ? undefined : this.run.fileRun ?? this.run.recordRun;
    const withinBudget = (): boolean => !this.signal.aborted;
    const current = stage?.preparing;
    if (stage !== undefined) {
      this.workBudget();
      if (current?.key !== reviewKey) stage.preparing = { key: reviewKey!, state: {} };
    }
    const attempt = await this.deps.invoker.compose({
      plane: entry.plane, id: entry.reference_id, ...splitFiles(values, executionConfig.files.key),
      ...(stage === undefined ? {} : { review: {
        key: reviewKey!, state: stage.preparing!.state, signal: this.signal, withinBudget,
        authenticateBlocks: stage.phase === phases.send,
        ...(expectedFile === undefined ? {} : { expectedFile }),
      } }),
    });
    if (stage !== undefined && !withinBudget()) {
      if ("composed" in attempt) this.deps.invoker.release(attempt.composed);
      throw this.interrupted();
    }
    if (stage !== undefined) delete stage.preparing;
    if ("error" in attempt) throw new RunStop(stops.compose_refused, interleave(texts.compose_refused, [operation, record.length ? interleave(texts.compose_for_record, [record]) : "", this.violationsSay(attempt.error)]), undefined, undefined, { operation, ...(record.length ? { record } : {}), error: attempt.error as JsonObject });
    return attempt.composed;
  }

  private violationsSay(error: Readonly<Record<string, unknown>>): string {
    const says: Readonly<Record<string, readonly string[]>> = texts.compose_violations;
    const bounds: Readonly<Record<string, string>> = texts.compose_bounds;
    const violations = Array.isArray(error.violations) ? error.violations.filter(isObject) : [];
    if (!violations.length) return interleave(texts.compose_code, [String(error[errorMembers.code] ?? texts.no_code)]);
    return violations.slice(0, limits.max_values_seen).map((violation) => {
      const known = says[String(violation.code)];
      const bound = typeof violation.bound === "string" ? bounds[violation.bound] ?? violation.bound : Array.isArray(violation.members) ? violation.members.map(String).join(texts.list_separator) : "";
      const input = String(violation.path ?? violation.key ?? "");
      return known === undefined ? interleave(says.other!, [input, String(violation.code)]) : interleave(known, [input, bound]);
    }).join(texts.sentence_separator);
  }

  private async read(operation: string, values: Readonly<Record<string, unknown>>, project: boolean): Promise<InvocationOutcome> {
    const composed = await this.compose(operation, values);
    let held = false;
    let rereads = 0;
    try {
      for (;;) {
        const outcome = await this.deps.invoker.send(composed, this.context, this.signal, { read_limits: limits.read_limits, ...(project ? { project: this.run.projection } : {}) });
        if (this.unsigned(outcome)) throw this.signInPause(outcome);
        held = outcome.continuation !== undefined;
        if (composed.effect === effects.read && outcome.error?.body_unreadable === true && rereads < limits.unreadable_read_retries) {
          rereads += 1;
          this.run.notes.push(interleave(texts.unreadable_reread, [operation]));
          continue;
        }
        return outcome;
      }
    } finally { if (!held) this.deps.invoker.release(composed); }
  }

  private origin(record: unknown): RecordOrigin | undefined {
    return record !== null && typeof record === "object" ? this.run.origins.get(record) : undefined;
  }

  private bound(record: unknown, records: string, member: string, ref: string): unknown {
    const origin = this.origin(record);
    if (origin !== undefined && !origin.members.has(member)) throw new RunStop(stops.in_kind_member_unmapped, interleave(texts.in_kind_member_unmapped, [shortMember(records, member), origin.operation, ref]));
    return memberValue(record, records, member);
  }

  private kinKey(value: unknown): string | undefined {
    return value === undefined || value === null || String(value).length === 0 ? undefined : normalized(String(value));
  }

  private mapRecord(record: unknown, join: KinRead): { readonly record: Record<string, unknown>; readonly unsupplied: readonly string[] } {
    const output: Record<string, unknown> = {};
    const unsupplied: string[] = [];
    for (const member of join[KEYS.members]) {
      let value = memberValue(record, join[KEYS.with][KEYS.records], member[KEYS.from]);
      if (value === undefined || value === null) continue;
      const mappings = member[KEYS.values];
      if (mappings !== undefined) {
        const mapped = mappings.find((entry) => entry[KEYS.from] === value);
        if (mapped === undefined) { unsupplied.push(member[KEYS.to]); continue; }
        value = mapped[KEYS.to];
      }
      const path = recordMemberPath(join[KEYS.list][KEYS.records], member[KEYS.to]);
      if (path === undefined || path.length === 0) continue;
      let target = output;
      for (const segment of path.slice(0, -1)) {
        const next = target[segment];
        target = isObject(next) ? next as Record<string, unknown> : (target[segment] = {}) as Record<string, unknown>;
      }
      target[path.at(-1)!] = value;
    }
    return { record: output, unsupplied };
  }

  private async kinBase(report: KinReport, operation: string, records: string, paging: Paging, combo: readonly MemberValue[], input?: string, value?: unknown): Promise<ListRead | "refused" | undefined> {
    if (this.signal.aborted) throw this.interrupted();
    const values = assemble(combo, await this.slots(operation));
    const key = canonical([operation, values]);
    const known = this.run.kinFailures.get(key);
    if (known !== undefined) { report.failures.push(known); return known.status === invoked.refused ? "refused" : undefined; }
    try { return await this.readBase(operation, records, paging, values); }
    catch (error) {
      const composing = error instanceof RunStop && error.reason === stops.compose_refused && !this.signal.aborted;
      const outcome = error instanceof RunStop ? error.outcome : undefined;
      if (composing) {
        const failure: KinFailure = { operation, status: stops.compose_refused, ...(input === undefined ? {} : { input }), ...(value === undefined ? {} : { value: value as JsonValue }) };
        this.run.kinFailures.set(key, failure);
        report.failures.push(failure);
        this.run.notes.push(interleave(texts.in_kind_failed, [operation, input === undefined ? "" : memberName(input), value === undefined ? "" : String(value), failure.status, texts.unknown_status]));
        return undefined;
      }
      if (outcome === undefined || this.signal.aborted) throw error;
      if (outcome.status !== invoked.failed && outcome.status !== invoked.refused) throw new RunStop(outcome.status, interleave(texts.in_kind_stopped, [operation, input === undefined ? "" : memberName(input), value === undefined ? "" : String(value)]) + (error as RunStop).detail, undefined, outcome);
      const code = outcome.error?.[errorMembers.error_code] ?? outcome.error?.[errorMembers.code];
      const failure: KinFailure = {
        operation, status: outcome.status,
        ...(input === undefined ? {} : { input }), ...(value === undefined ? {} : { value: value as JsonValue }),
        ...(outcome.http_status === undefined ? {} : { http_status: outcome.http_status }), ...(typeof code === "string" ? { code } : {}),
      };
      this.run.kinFailures.set(key, failure);
      report.failures.push(failure);
      this.run.notes.push(interleave(texts.in_kind_failed, [operation, input === undefined ? "" : memberName(input), value === undefined ? "" : String(value), outcome.status, String(outcome.http_status ?? texts.unknown_status)]));
      return outcome.status === invoked.refused ? "refused" : undefined;
    }
  }

  private async joinRead(join: KinRead, base: ListRead, merged: unknown[], entries: readonly MemberValue[]): Promise<KinReport> {
    const report: KinReport = { group: join.group, operation: join[KEYS.with][KEYS.operation], reads: 0, matched: 0, added: 0, differing: 0, skipped: 0, unmapped: 0, incomplete: false, failures: [] };
    if (join.unavailable !== undefined) { report.unavailable = join.unavailable; return report; }
    const loaded = this.deps.corpus.valueSource(join[KEYS.with][KEYS.operation]);
    const paging = isLoaded(loaded) ? loaded.document[KEYS.lists]?.find((list) => list[KEYS.records] === join[KEYS.with][KEYS.records])?.[KEYS.paging] : undefined;
    if (!isLoaded(loaded) || paging === undefined) return report;
    const fixed: MemberValue[] = [];
    const fan = (join[KEYS.inputs] ?? []).find((input) => input[KEYS.from_records] !== undefined);
    for (const input of join[KEYS.inputs] ?? []) {
      if (input[KEYS.from_input] === undefined) continue;
      const value = entries.find((entry) => entry.member === input[KEYS.from_input])?.value;
      if (value !== undefined) fixed.push({ member: input[KEYS.input], value });
    }
    let combos: MemberValue[][] = [fixed];
    const fromRecords = fan?.[KEYS.from_records];
    if (fan !== undefined && fromRecords !== undefined) {
      const parents = new Map<string, unknown>();
      const keep = (value: unknown): void => { const key = this.kinKey(value); if (key !== undefined && !parents.has(key)) parents.set(key, value); };
      for (const record of base.records) keep(memberValue(record, join[KEYS.list][KEYS.records], fromRecords));
      const source = fan[KEYS.and_own_source] === true ? loaded.document[KEYS.members].find((member) => member[KEYS.member] === fan[KEYS.input])?.[KEYS.source] : undefined;
      if (isIdentitySource(source)) {
        const own = await this.kinBase(report, source[KEYS.operation], source[KEYS.records], source[KEYS.paging], []);
        if (own !== undefined && own !== "refused") for (const record of own.records) keep(memberValue(record, source[KEYS.records], source[KEYS.identity]));
      }
      const all = [...parents.values()];
      report.skipped = Math.max(all.length - limits.in_kind_max_reads, 0);
      combos = all.slice(0, limits.in_kind_max_reads).map((value) => [...fixed, { member: fan[KEYS.input], value }]);
    }
    const index = new Map<string, unknown>();
    for (const record of merged) { const key = this.kinKey(memberValue(record, join[KEYS.list][KEYS.records], join[KEYS.list][KEYS.key])); if (key !== undefined) index.set(key, record); }
    const members = new Set(join[KEYS.members].map((member) => member[KEYS.to]));
    const writes = (join[KEYS.writes] ?? []).map((write) => write[KEYS.operation]);
    const matched = new Set<string>();
    for (const [position, combo] of combos.entries()) {
      const read = await this.kinBase(report, join[KEYS.with][KEYS.operation], join[KEYS.with][KEYS.records], paging, combo, fan?.[KEYS.input], fan === undefined ? undefined : combo.at(-1)?.value);
      if (read === "refused") { report.skipped += combos.length - position - 1; break; }
      if (read === undefined) continue;
      report.reads += 1;
      if (!read.complete) report.incomplete = true;
      for (const record of read.records) {
        if (!(join[KEYS.where] ?? []).every((condition) => equalValue(memberValue(record, join[KEYS.with][KEYS.records], condition[KEYS.member]), entries.find((entry) => entry.member === condition[KEYS.equals_input])?.value))) continue;
        const key = this.kinKey(memberValue(record, join[KEYS.with][KEYS.records], join[KEYS.with][KEYS.key]));
        if (key === undefined) continue;
        const mapped = this.mapRecord(record, join);
        const existing = index.get(key);
        if (existing !== undefined) {
          if (this.origin(existing) !== undefined || matched.has(key)) continue;
          matched.add(key);
          report.matched += 1;
          if (join[KEYS.members].some((member) => { const left = memberValue(existing, join[KEYS.list][KEYS.records], member[KEYS.to]); const right = memberValue(mapped.record, join[KEYS.list][KEYS.records], member[KEYS.to]); return left !== undefined && left !== null && right !== undefined && !equalValue(left, right); })) report.differing += 1;
          continue;
        }
        this.run.origins.set(mapped.record, { group: join.group, operation: join[KEYS.with][KEYS.operation], key: memberValue(record, join[KEYS.with][KEYS.records], join[KEYS.with][KEYS.key]) as JsonValue, record, members: mapped.unsupplied.length ? new Set([...members].filter((member) => !mapped.unsupplied.includes(member))) : members, writes });
        index.set(key, mapped.record);
        merged.push(mapped.record);
        report.added += 1;
        if (mapped.unsupplied.length) report.unmapped += 1;
      }
    }
    return report;
  }

  private async readList(operation: string, records: string, paging: Paging, values: Record<string, unknown>, entries: readonly MemberValue[]): Promise<ListRead> {
    const base = await this.readBase(operation, records, paging, values);
    const joins = this.deps.corpus.kin.reads(operation, records);
    if (!joins.length) return base;
    const key = canonical([operation, values]);
    const held = this.run.unions.get(key);
    if (held !== undefined) return held;
    const merged = [...base.records];
    const reports: KinReport[] = [];
    for (const join of joins) reports.push(await this.joinRead(join, base, merged, entries));
    const union: ListRead = { records: merged, complete: base.complete, first_page_only: base.first_page_only, pages: base.pages, in_kind: reports };
    this.run.unions.set(key, union);
    return union;
  }

  private kinSummary(read: ListRead): string {
    return (read.in_kind ?? []).map((report) => interleave(texts.in_kind_summary, [report.operation, String(report.added), String(report.failures.length), String(report.skipped)]) + (report.incomplete ? texts.in_kind_incomplete : "")).join("");
  }

  private async readBase(operation: string, records: string, paging: Paging, values: Record<string, unknown>): Promise<ListRead> {
    const key = canonical([operation, values]);
    const cached = this.run.reads.get(key);
    if (cached !== undefined) return cached;
    let all: unknown[] = [];
    let complete = true;
    let pages = 0;
    let status: number | undefined;
    let stop: ReadStop | undefined;
    const top = paging[KEYS.top];
    const skip = paging[KEYS.skip];
    if (paging[KEYS.by] === pagingModes.offset && top !== undefined && skip !== undefined) {
      const size = paging[KEYS.page_size] ?? limits.offset_page_size;
      const saved = this.tracksRecordSelection() ? this.run.offsetReads ??= new Map() : undefined;
      const progress: OffsetReadProgress = saved?.get(key) ?? { records: [], skip: 0, pages: 0 };
      saved?.set(key, progress);
      for (;;) {
        if (saved !== undefined) this.workBudget();
        const outcome = await this.read(operation, { ...values, ...assemble([{ member: top, value: size }, { member: skip, value: progress.skip }], await this.slots(operation)) }, false);
        if (outcome.status !== invoked.completed) throw this.failure(operation, outcome);
        if (outcome.http_status !== undefined) progress.status = outcome.http_status;
        const page = recordsOf(outcome.body, records) ?? [];
        for (const record of page) progress.records.push(record);
        progress.pages += 1;
        if (page.length < size) break;
        progress.skip += page.length;
        if (progress.pages >= limits.read_limits.max_pages || progress.records.length >= limits.read_limits.max_items) {
          complete = false;
          stop = { reason: progress.pages >= limits.read_limits.max_pages ? limits.stop_max_pages : limits.stop_max_items, pages: progress.pages, throttled: false };
          break;
        }
      }
      all = progress.records;
      pages = progress.pages;
      status = progress.status;
      saved?.delete(key);
    } else {
      const outcome = await this.read(operation, values, false);
      if (outcome.status !== invoked.completed && outcome.status !== invoked.in_progress) throw this.failure(operation, outcome);
      status = outcome.http_status;
      for (const record of recordsOf(outcome.body, records) ?? []) all.push(record);
      complete = outcome.status === invoked.completed && outcome.complete !== false && paging[KEYS.by] !== pagingModes["first-page-only"];
      pages = outcome.pages ?? outcome.read_stop?.pages ?? 1;
      if (!complete && outcome.read_stop !== undefined) stop = outcome.read_stop;
    }
    const result: ListRead = { records: all, complete, first_page_only: paging[KEYS.by] === pagingModes["first-page-only"], pages, ...(status === undefined ? {} : { http_status: status }), ...(stop === undefined ? {} : { stop }) };
    this.run.reads.set(key, result);
    await this.deps.disk?.read(this.run.id, { key, read: result });
    return result;
  }

  private answer(operation: string, outcome: InvocationOutcome, error: Readonly<Record<string, unknown>>): { readonly facts: JsonObject; readonly http: string; readonly code: string; readonly message: string } {
    const stated = error[errorMembers.http_status];
    const errorCode = error[errorMembers.error_code];
    const plainCode = error[errorMembers.code];
    const httpStatus = typeof stated === "number" ? stated : outcome.http_status;
    const code = typeof errorCode === "string" || typeof errorCode === "number" ? String(errorCode) : typeof plainCode === "string" ? plainCode : undefined;
    const said = [error[errorMembers.error_message], error[errorMembers.reason], error[errorMembers.message]].find((value): value is string => typeof value === "string" && value.length > 0);
    return {
      facts: { operation, ...(httpStatus === undefined ? {} : { http_status: httpStatus }), ...(code === undefined ? {} : { error_code: code }), ...(said === undefined ? {} : { message: said }) },
      http: httpStatus === undefined ? texts.unknown_status : String(httpStatus), code: code ?? texts.no_code, message: said === undefined ? "" : interleave(texts.message_part, [firstLine(said)]),
    };
  }

  private failure(operation: string, outcome: InvocationOutcome): RunStop {
    const answer = this.answer(operation, outcome, outcome.error ?? {});
    return new RunStop(outcome.status, interleave(texts.read_failed, [operation, answer.http, answer.code, answer.message]), undefined, outcome, { ...answer.facts, resumable: false });
  }

  private async slots(operation: string): Promise<ReadonlySet<string>> {
    return (await this.deps.corpus.form(operation)).slot_keys;
  }

  private resolveBinding(input: PlanInput, binding: Binding | undefined, item?: RunItem): Resolved {
    if (binding === undefined) return undefined;
    switch (binding.kind) {
      case bindings.value: return binding.value;
      case bindings.token: return this.token(binding.token, input.ref).value;
      case bindings.file: return new FileReference(binding.path);
      case bindings.files: return binding.paths.map((path) => new FileReference(path));
      case bindings.select: return binding.token === undefined ? this.run.selections.get(binding.step)?.identities[0] : this.token(binding.token, input.ref, this.sourceOperation(input)).value;
      case bindings.each: return item?.batch_for === input.ref ? item.batch?.identities : this.run.selections.get(input.ref)?.identities;
      case bindings.set: {
        if (item === undefined) return undefined;
        if (binding.files !== undefined) return typeof item.identity === "string" ? new FileReference(item.identity) : undefined;
        if (binding.step === this.plan.set?.outer) return item.outer?.identity;
        return this.plan.set?.fills ? item.batch?.identities : item.identity;
      }
      case bindings.same_as: {
        const target = this.input(binding.ref);
        return target === undefined ? undefined : this.resolveBinding(target, target.binding, item);
      }
      case bindings.context: {
        const target = this.input(binding.ref);
        if (target !== undefined) return this.resolveBinding(target, target.binding, item);
        return this.run.selections.get(binding.ref)?.identities[0];
      }
      case bindings.from_record: {
        if (this.fileSet() !== undefined && binding.set === this.plan.set?.ref) return isObject(item?.record) ? item.record[binding.member] as Resolved : undefined;
        const set = this.step(binding.set);
        const record = binding.set === this.plan.set?.outer ? item?.outer?.record : item?.record;
        return record === undefined || set?.source === undefined ? undefined : this.bound(record, set.source[KEYS.records], binding.member, input.ref);
      }
      case bindings.hand_over: return this.withCarried(input, binding.step, binding.carries, this.handedOver(input, binding.step, binding.returns, binding.state, item), item);
      case bindings.same_record: return this.allowedCopy(input, binding.allowed, this.sameRecord(binding.anchor, binding.record_member, item));
      default: return undefined;
    }
  }

  private token(key: string, ref: string, operation?: string): RecordToken {
    const token = this.deps.store.resolve(key, this.owner());
    if (token === undefined || operation !== undefined && (token.kind !== tokenKinds.record || token.operation !== operation)) throw new RunStop(stops.token_unknown, interleave(texts.token_unknown, [ref]));
    return token;
  }

  private anchorRecords(anchorRef: string, item?: RunItem): { readonly records: readonly unknown[]; readonly many: boolean } | undefined {
    const anchor = this.input(anchorRef);
    const binding = anchor?.binding;
    if (binding === undefined) return undefined;
    if (binding.kind === bindings.same_as) return this.anchorRecords(binding.ref, item);
    if (binding.kind === bindings.select) return { records: binding.token === undefined ? this.run.selections.get(binding.step)?.records.slice(0, 1) ?? [] : [this.token(binding.token, anchorRef, this.sourceOperation(anchor!)).record], many: false };
    if (binding.kind === bindings.each) return { records: item?.batch_for === anchorRef ? item.batch?.records ?? [] : this.run.selections.get(anchorRef)?.records ?? [], many: true };
    if (binding.kind === bindings.set && item !== undefined && binding.step === this.plan.set?.outer) return { records: item.outer === undefined ? [] : [item.outer.record], many: false };
    if (binding.kind === bindings.set && item !== undefined) return this.plan.set?.fills ? { records: item.batch?.records ?? [], many: true } : { records: item.record === undefined ? [] : [item.record], many: false };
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

  private sameRecord(anchorRef: string, recordMember: string, item?: RunItem): Resolved {
    const found = this.anchorRecords(anchorRef, item);
    const anchor = this.input(anchorRef);
    const stepKey = anchor?.binding?.kind === bindings.set ? anchor.binding.step : anchor?.binding?.kind === bindings.select ? anchor.binding.step : anchorRef;
    const records = this.step(stepKey)?.source?.[KEYS.records];
    if (found === undefined || records === undefined) return undefined;
    const values = found.records.map((record) => this.bound(record, records, recordMember, anchorRef));
    return found.many ? values : values[0];
  }

  private handedOver(input: PlanInput, producer: string, returns: string, state: JobState | undefined, item?: RunItem): Resolved {
    const result = this.held(item, producer);
    if (this.rehearsing && (result === undefined || result.outcome === outcomes.awaiting_confirmation)) return new StandIn(input.member);
    if (result === undefined || !(result.outcome === invoked.completed || result.outcome === invoked.accepted && state !== undefined)) throw new Waiting(producer);
    return this.extract(input, producer, returns, result);
  }

  private withCarried(input: PlanInput, producer: string, carries: readonly ContentCarry[] | undefined, value: Resolved, item?: RunItem): Resolved {
    if (carries === undefined || !isObject(value)) return value;
    let sent: MemberValue[];
    try { sent = this.memberValues(producer, item); } catch { return value; }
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

  private extract(input: PlanInput, producer: string, returns: string, result: StepResult): Resolved {
    const at = returns.indexOf(addresses.separator);
    const section = returns.slice(0, at);
    const path = returns.slice(at + addresses.separator.length);
    let value: unknown;
    if (section === addresses.response_section) value = readPath(result.body, path.split(addresses.member_separator));
    else value = this.locationValue(result.headers?.[path.toLowerCase()], this.step(input.step)?.operation ?? "", input.member);
    if (value === undefined || value === null) throw new RunStop(stops.handed_value_missing, interleave(texts.handed_value_missing, [input.ref, producer]));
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
      const resolved = this.resolveBinding(input, input.binding, item);
      const value = resolved instanceof StandIn || this.rehearsing && resolved === undefined && input.binding !== undefined && input.binding.kind !== bindings.value ? this.standIn(input) : resolved;
      if (value !== undefined) entries.push({ member: input.member, value: this.fitted(input, value) });
    }
    return entries;
  }

  private standIn(input: PlanInput): Resolved {
    this.stoodIn.add(input.member);
    const value = this.forms.get(this.step(input.step)?.operation ?? "")?.standIn?.(input.member);
    if (value === undefined) this.unrehearsed = true;
    return value;
  }

  private async rehearse(goals: readonly PlanStep[], items: readonly RunItem[], pending: readonly (PendingWrite | ReviewedWrite)[]): Promise<void> {
    for (const item of items) {
      const first = goals.find((goal) => pending.some((write) => write.step === goal.key && write.item === item.index));
      if (first === undefined || item.withheld !== undefined) continue;
      for (const goal of goals.slice(goals.indexOf(first) + 1)) {
        if (goal.effect !== effects.write || item.steps.get(goal.key) !== undefined || this.runsOnce(goal.key) !== (item === this.run.once)) continue;
        this.rehearsing = true;
        this.stoodIn.clear();
        this.unrehearsed = false;
        let entries: MemberValue[] | undefined;
        try { entries = this.memberValues(goal.key, item); }
        catch { entries = undefined; }
        finally { this.rehearsing = false; }
        if (entries === undefined || this.unrehearsed) continue;
        const entry = this.deps.corpus.operation(goal.operation)!;
        const attempt = await this.deps.invoker.compose({ plane: entry.plane, id: entry.reference_id, ...splitFiles(assemble(entries, await this.slots(goal.operation)), executionConfig.files.key) });
        if (!("error" in attempt)) { this.deps.invoker.release(attempt.composed); continue; }
        const violations = Array.isArray(attempt.error.violations) ? attempt.error.violations.filter(isObject) : [];
        const slots = await this.slots(goal.operation);
        const stood = new Set([...this.stoodIn].flatMap((member) => [slotKeyOf(member, slots) ?? member, ...slotKeysWithin(member, slots).map((inner) => inner.key)]));
        const own = violations.filter((violation) => !stood.has(String(violation.key ?? "")));
        if (violations.length > 0 && own.length === 0) continue;
        for (const write of pending) if ("composed" in write) this.deps.invoker.release(write.composed);
        for (const write of pending) (write.item === this.run.once?.index && this.runsOnce(write.step) ? this.run.once : this.run.items?.find((candidate) => candidate.index === write.item))?.steps.delete(write.step);
        throw new RunStop(stops.compose_refused, interleave(texts.later_write_refused, [goal.operation, first.operation, item.name.length ? interleave(texts.compose_for_record, [item.name]) : "", this.violationsSay({ ...attempt.error, violations: own })]), undefined, undefined, { operation: goal.operation, after: first.operation, error: { ...attempt.error, violations: own } as JsonObject });
      }
    }
  }

  private fitted(input: PlanInput, value: Resolved): Resolved {
    const fit = this.forms.get(this.step(input.step)?.operation ?? "")?.fit;
    if (fit === undefined || input.binding === undefined || unfitted.includes(input.binding.kind)) return value;
    const one = (entry: unknown): unknown => {
      if (typeof entry !== "string") return entry;
      const made = fit(input.member, entry);
      if (made.misfit === true) throw new RunStop(stops.format_misfit, interleave(texts.format_misfit, [JSON.stringify(entry), formatName(made.from), input.ref, formatName(made.to)]));
      if (made.read !== undefined && !this.run.conversions.some((known) => known.ref === input.ref && known.read === made.read)) { this.run.conversions.push({ ref: input.ref, read: made.read, sent: made.value, from: made.from ?? "", to: made.to ?? "" }); if (this.run.conversions.length <= limits.max_names) this.run.notes.push(convertedSays(this.run.conversions.at(-1)!)); }
      return made.value;
    };
    return Array.isArray(value) ? value.map(one) : one(value);
  }

  private async lookup(step: PlanStep, source: IdentitySource, item?: RunItem): Promise<ListRead> {
    let entries: MemberValue[];
    try { entries = this.memberValues(step.key, item); }
    catch (error) {
      if (error instanceof Waiting) throw new RunStop(stops.lookup_after_write, step.key);
      throw error;
    }
    const values = assemble(entries, await this.slots(step.operation));
    return this.unique(await this.readList(step.operation, source[KEYS.records], source[KEYS.paging], values, entries), source);
  }

  private async resolveStep(step: PlanStep, item?: RunItem): Promise<void> {
    const source = step.source;
    if (source === undefined) return;
    const served = step.serves === undefined ? undefined : this.input(step.serves);
    const binding = served?.binding;
    if (binding?.kind === bindings.select && binding.token !== undefined) {
      this.run.selections.set(step.key, chosen(this.token(binding.token, step.key, step.operation)));
      return;
    }
    if (step.role === roles.condition && step.condition_match?.token !== undefined) {
      this.run.selections.set(step.key, chosen(this.token(step.condition_match.token, step.key, step.operation)));
      return;
    }
    const perRecord = this.plan.inputs.some((input) => input.step === step.key && input.binding?.kind === bindings.record_member);
    if (step.role === roles.condition && perRecord) return;
    const read = await this.lookup(step, source, item);
    this.run.lookups.set(step.key, read);
    if (step.role === roles.selection) { this.run.selections.set(step.key, await this.select(step, source, read)); return; }
    const specs = binding?.kind === bindings.each ? binding.elements : step.role === roles.condition ? (step.condition_match === undefined ? [] : [step.condition_match]) : binding?.kind === bindings.select ? [binding] : [];
    const consumerMember = served === undefined ? undefined : this.memberDocument(served);
    const narrow = await this.narrowing(source);
    const constraints = this.constraints(step, source, item);
    const selected: unknown[] = [];
    const outside: OutsideList[] = [];
    for (const spec of specs) {
      if (spec.token !== undefined) { selected.push(this.token(spec.token, step.key, step.operation).record); continue; }
      const fit = served === undefined ? undefined : this.forms.get(this.step(served.step)?.operation ?? "")?.fit;
      const candidates = lookupCandidates(read.records, source, spec, narrow, constraints, consumerMember?.[KEYS.meanings], fit === undefined || served === undefined ? undefined : (value) => typeof value === "string" ? fit(served.member, value).value : value);
      if (candidates.length === 0 && spec.id !== undefined && (step.if_unlisted ?? []).length > 0) {
        const accepted = await this.outsideList(step, source, read, spec.id, item);
        selected.push(accepted.record);
        outside.push(accepted.report);
        continue;
      }
      if (candidates.length !== 1 || !read.complete) throw this.matchQuestion(step, source, read, candidates, spec);
      selected.push(candidates[0]);
    }
    const consumerMany = consumerMember?.[KEYS.many];
    if (binding?.kind === bindings.each && consumerMany !== undefined) this.checkElements(served!, consumerMany, source, selected, this.splittable(served!));
    this.run.selections.set(step.key, {
      records: selected, identities: selected.map((record) => this.bound(record, source[KEYS.records], source[KEYS.identity], step.key) as JsonValue),
      names: selected.map((record) => this.selectedName(record, source)), read, ...(outside.length ? { outside_list: outside } : {}),
    });
  }

  private selectedName(record: unknown, source: IdentitySource): string {
    const report = record !== null && typeof record === "object" ? this.run.unlisted.get(record) : undefined;
    if (report === undefined || report.name !== undefined) return report?.name ?? recordName(record, source);
    return interleave(texts.unlisted_name, [String(report.id)]);
  }

  private statusText(read: ProbeRead): string {
    return read.http_status === undefined ? read.status : interleave(texts.http_status, [String(read.http_status)]);
  }

  private probeText(read: ProbeRead): string {
    return interleave(texts.probe_status, [read.operation, this.statusText(read)]);
  }

  private probeFailure(probe: UnlistedProbe, error: unknown): ProbeRead {
    if (error instanceof RunStop && error.reason === stops.compose_refused && !this.signal.aborted) return { operation: probe.operation, kind: probe.kind, status: error.reason };
    const outcome = error instanceof RunStop ? error.outcome : undefined;
    if (outcome === undefined || this.signal.aborted || outcome.status !== invoked.failed && outcome.status !== invoked.refused) throw error;
    return { operation: probe.operation, kind: probe.kind, status: outcome.status, ...(outcome.http_status === undefined ? {} : { http_status: outcome.http_status }) };
  }

  private async probe(probe: UnlistedProbe, source: IdentitySource, values: Record<string, unknown>, id: string): Promise<{ readonly read: ProbeRead; readonly record?: unknown }> {
    if (probe.kind === readerKinds.list) {
      try {
        const read = await this.readBase(probe.operation, probe.records ?? "", probe.paging ?? { [KEYS.by]: pagingModes.none }, values);
        return { read: { operation: probe.operation, kind: probe.kind, status: invoked.completed, ...(read.http_status === undefined ? {} : { http_status: read.http_status }) }, record: {} };
      } catch (error) { return { read: this.probeFailure(probe, error) }; }
    }
    let outcome: InvocationOutcome;
    try { outcome = await this.read(probe.operation, values, false); }
    catch (error) { return { read: this.probeFailure(probe, error) }; }
    if (outcome.status !== invoked.completed) return { read: this.probeFailure(probe, this.failure(probe.operation, outcome)) };
    const path = recordMemberPath(source[KEYS.records], source[KEYS.identity]);
    const same = path !== undefined && equalValue(readPath(outcome.body, path), id);
    const read: ProbeRead = { operation: probe.operation, kind: probe.kind, status: same ? invoked.completed : limits.different_id_status, ...(outcome.http_status === undefined ? {} : { http_status: outcome.http_status }) };
    return same && isObject(outcome.body) ? { read, record: outcome.body } : { read };
  }

  private async outsideList(step: PlanStep, source: IdentitySource, read: ListRead, id: string, item?: RunItem): Promise<{ readonly record: object; readonly report: OutsideList }> {
    const parents = this.memberValues(step.key, item).filter((entry) => requestAddress(entry.member)?.section === planningConfig.readers.path_section);
    const tried: ProbeRead[] = [];
    for (const probe of step.if_unlisted ?? []) {
      const entries = [...parents.filter((entry) => entry.member !== probe.input), { member: probe.input, value: id }];
      const attempt = await this.probe(probe, source, assemble(entries, await this.slots(probe.operation)), id);
      if (attempt.record === undefined) { tried.push(attempt.read); continue; }
      const path = recordMemberPath(source[KEYS.records], source[KEYS.identity]) ?? [];
      const record: object = probe.kind === readerKinds.record ? attempt.record as object : path.reduceRight<unknown>((inner, segment) => ({ [segment]: inner }), id) as object;
      const nameMember = source[KEYS.name];
      const named = probe.kind === readerKinds.record && nameMember !== null ? memberValue(record, source[KEYS.records], nameMember) : undefined;
      const report: OutsideList = {
        id, list: source[KEYS.operation], collection: source[KEYS.collection], list_complete: read.complete,
        ...(typeof named === "string" && named.length ? { name: named } : {}), proven_by: attempt.read, tried,
      };
      this.run.unlisted.set(record, report);
      this.run.notes.push(interleave(texts.outside_list_note, [id, source[KEYS.collection], source[KEYS.operation], probe.operation, this.statusText(attempt.read), tried.length ? interleave(texts.tried_first, [tried.map((entry) => this.probeText(entry)).join(texts.list_separator)]) : ""]));
      return { record, report };
    }
    throw this.matchQuestion(step, source, read, [], { id }, tried);
  }

  private splittable(input: PlanInput): boolean {
    const goals = this.goals();
    return this.plan.set === undefined && goals.length === 1 && goals[0]!.key === input.step;
  }

  private checkElements(input: PlanInput, many: ManyInput, source: IdentitySource, selected: readonly unknown[], split: boolean): void {
    const maxItems = many[KEYS.max_items];
    if (maxItems === undefined || split) return;
    const shared = this.sharedCount(input.step, many);
    if (selected.length + shared > maxItems) throw new RunStop(stops.element_limit, interleave(texts.element_limit, [String(maxItems), [input.member, ...many[KEYS.max_items_shared_with] ?? []].join(texts.list_separator), String(selected.length + shared)]));
  }

  private sharedCount(stepKey: string, many: ManyInput, item?: RunItem): number {
    return (many[KEYS.max_items_shared_with] ?? []).reduce((count, other) => {
      const otherInput = this.input(stepKey + refSeparator + other);
      if (otherInput === undefined || otherInput.binding?.kind === bindings.each && !this.run.selections.has(otherInput.ref)) return count;
      const value = this.resolveBinding(otherInput, otherInput.binding, item);
      return count + (Array.isArray(value) ? value.length : value === undefined ? 0 : 1);
    }, 0);
  }

  private memberDocument(input: PlanInput) {
    const operation = this.step(input.step)?.operation;
    const loaded = operation === undefined ? undefined : this.deps.corpus.valueSource(operation);
    return isLoaded(loaded) ? loaded.document[KEYS.members].find((member) => member[KEYS.member] === input.member) : undefined;
  }

  private sourceOperation(input: PlanInput): string {
    const source = this.memberDocument(input)?.[KEYS.source];
    return isIdentitySource(source) ? source[KEYS.operation] : "";
  }

  private async narrowing(source: IdentitySource): Promise<Map<string, Narrowing>> {
    const narrow = new Map<string, Narrowing>();
    const loaded = this.deps.corpus.valueSource(source[KEYS.operation]);
    const conditions = isLoaded(loaded) ? (loaded.document[KEYS.lists] ?? []).find((list) => list[KEYS.records] === source[KEYS.records])?.[KEYS.conditions] ?? [] : [];
    for (const entry of source[KEYS.select_by] ?? []) {
      const meanings = conditions.find((condition) => condition[KEYS.member] === entry[KEYS.member])?.[KEYS.meanings];
      narrow.set(entry[KEYS.member], { values: await this.deps.corpus.enumValues(entry[KEYS.enum_ref]), ...(meanings === undefined ? {} : { meanings }) });
    }
    for (const entry of typedMatch(conditions, source[KEYS.records])) {
      if (narrow.has(entry.member)) continue;
      const condition = conditions.find((candidate) => candidate[KEYS.member] === entry.member)!;
      if (entry.compare !== compareModes.fixed_values) { narrow.set(entry.member, { compare: entry.compare, values: [] }); continue; }
      const enumRef = condition[KEYS.enum_ref];
      narrow.set(entry.member, { values: condition[KEYS.values] ?? (enumRef === undefined ? [] : await this.deps.corpus.enumValues(enumRef)), ...(condition[KEYS.meanings] === undefined ? {} : { meanings: condition[KEYS.meanings] }) });
    }
    return narrow;
  }

  private constraints(step: PlanStep, source: IdentitySource, item?: RunItem): { member: string; value: unknown }[] {
    const consumer = step.serves === undefined ? undefined : this.input(step.serves)?.step;
    if (consumer === undefined) return [];
    return (source[KEYS.match] ?? []).map((entry) => {
      const target = this.input(consumer + refSeparator + entry[KEYS.equals]);
      return { member: entry[KEYS.record_member], value: target === undefined ? undefined : this.resolveBinding(target, target.binding, item) };
    });
  }

  private incomplete(collection: string, read: ListRead): RunStop {
    const reasons: Readonly<Record<string, string>> = texts.stop_reasons;
    const stop = read.stop;
    const reason = stop === undefined ? reasons.unknown! : reasons[stop.reason] ?? stop.reason;
    const error = stop?.page_error;
    const stated = error?.[errorMembers.http_status];
    const errorCode = error?.[errorMembers.error_code];
    const plainCode = error?.[errorMembers.code];
    const httpStatus = typeof stated === "number" ? String(stated) : undefined;
    const code = typeof errorCode === "string" || typeof errorCode === "number" ? String(errorCode) : typeof plainCode === "string" ? plainCode : texts.no_code;
    const answer = httpStatus === undefined ? "" : interleave(texts.page_answer, [httpStatus, code, stop?.retry_after_ms === undefined ? "" : interleave(texts.retry_after, [String(stop.retry_after_ms)])]);
    return new RunStop(stops.list_incomplete, interleave(texts.list_incomplete, [collection, reason, String(read.pages), String(read.records.length)]) + answer + texts.list_incomplete_remedy, undefined, undefined, {
      list: collection, stop_reason: stop?.reason ?? null, pages_read: read.pages, records_read: read.records.length,
      ...(httpStatus === undefined ? {} : { http_status: Number(httpStatus) }), ...(errorCode === undefined ? {} : { error_code: code }), ...(stop?.retry_after_ms === undefined ? {} : { retry_after_ms: stop.retry_after_ms }), resumable: false,
    });
  }

  private unique(read: ListRead, source: IdentitySource): ListRead {
    const seen = new Set<string>();
    const kept: unknown[] = [];
    for (const record of read.records) {
      const value = memberValue(record, source[KEYS.records], source[KEYS.identity]);
      const key = value === undefined || value === null || String(value).length === 0 ? undefined : normalized(String(value));
      if (key !== undefined && seen.has(key)) continue;
      if (key !== undefined) seen.add(key);
      kept.push(record);
    }
    const dropped = read.records.length - kept.length;
    if (dropped === 0) return read;
    this.run.notes.push(interleave(texts.duplicates_dropped, [source[KEYS.collection], String(dropped)]));
    return { ...read, records: kept, duplicates: dropped };
  }

  private unlistedSentence(step: PlanStep, source: IdentitySource, spec: { readonly id?: string }, unconfirmed?: readonly ProbeRead[]): string {
    if (unconfirmed !== undefined) return interleave(texts.id_not_confirmed, [unconfirmed.map((entry) => this.probeText(entry)).join(texts.list_separator)]);
    if (spec.id !== undefined) return step.if_unlisted !== undefined ? texts.no_read_by_id : "";
    return this.deps.corpus.readers(source).length ? texts.by_id_only : "";
  }

  private matchQuestion(step: PlanStep, source: IdentitySource, read: ListRead, candidates: readonly unknown[], spec: { readonly match?: Readonly<Record<string, JsonValue>>; readonly id?: string }, unconfirmed?: readonly ProbeRead[]): RunStop {
    const label = interleave(planningConfig.texts.list_label, [source[KEYS.collection], source[KEYS.operation]]);
    const given = spec.match === undefined ? interleave(texts.match_id, [JSON.stringify(spec.id ?? null)])
      : Object.entries(spec.match).map(([member, value]) => interleave(texts.match_pair, [shortMember(source[KEYS.records], member), JSON.stringify(value)])).join(texts.match_joiner);
    const qualification = (read.first_page_only ? texts.first_page_only : "") + (source[KEYS.scope] === listScopes.caller && candidates.length === 0 ? texts.caller_scope : "")
      + (candidates.length === 0 ? this.unlistedSentence(step, source, spec, unconfirmed) : "");
    if (!read.complete && !read.first_page_only && unconfirmed === undefined) return this.incomplete(label, read);
    const everything = candidates.length === 0 && read.complete && read.records.length <= limits.max_candidates;
    const offered = everything ? read.records : candidates;
    const shown = offered.slice(0, limits.max_candidates);
    const used = Object.keys(spec.match ?? {});
    const shows = shownRecords(step.list, source, shown, shown.map((record) => recordName(record, source)), used);
    const unlisted = offered.length > limits.max_candidates || candidates.length === 0 && !everything && read.records.length > 0;
    const listed = shown.map((record, index) => ({
      token: this.issue({ kind: tokenKinds.record, operation: step.operation, value: memberValue(record, source[KEYS.records], source[KEYS.identity]) as JsonValue, record, name: recordName(record, source) }),
      name: recordName(record, source), id: memberValue(record, source[KEYS.records], source[KEYS.identity]) as JsonValue ?? null,
      ...(Object.keys(shows[index]!.show).length ? { show: shows[index]!.show } : {}),
      ...(shows[index]!.naming.unnamed ? { no_name: true, named_by: shortMember(source[KEYS.records], shows[index]!.naming.member) } : {}),
    }));
    const ref = step.serves ?? step.key;
    const more = candidates.length > listed.length ? interleave(texts.candidates_cut, [String(candidates.length), String(listed.length)])
      : unlisted ? interleave(texts.not_listed, [String(read.records.length)]) : everything && listed.length ? texts.all_listed : "";
    const client = candidates.length > listed.length ? texts.candidates_cut_client : unlisted ? texts.not_listed_client : undefined;
    const unreturned = candidates.length === 0 ? this.unreturned(read, source[KEYS.records], used) : [];
    const missing = unreturned.length ? interleave(texts.member_not_returned, [unreturned.map((member) => shortMember(source[KEYS.records], member)).join(texts.list_separator), String(read.records.length)]) : "";
    const ask = interleave(candidates.length === 0 ? texts.zero_match : candidates.length === 1 ? texts.single_unconfirmed : texts.several_match, [label, given, qualification]) + missing + more + (kinComplete(read) ? "" : this.kinSummary(read));
    const consumer = step.serves === undefined ? undefined : this.input(step.serves);
    const needing = consumer === undefined ? undefined : this.step(consumer.step);
    const why = needing === undefined ? interleave(texts.why_step, [step.key]) : interleave(planningConfig.texts.why_goal, [needing.operation, needing.name]);
    return new RunStop(unconfirmed !== undefined ? stops.id_not_confirmed : candidates.length === 0 ? stops.no_match : stops.several_matches, ask, {
      ref, kind: valueKinds.identity, ask, why,
      answer_forms: { token: listed.length > 0, match: source[KEYS.match_on].filter((member) => !unreturned.includes(member)).map((member) => shortMember(source[KEYS.records], member)) },
      facts: {
        records_read: read.records.length, list_complete: read.complete, ...(unreturned.length ? { not_returned: unreturned.map((member) => shortMember(source[KEYS.records], member)) } : {}), ...(client === undefined ? {} : { for_client: client, read: { step: step.key } }), ...(read.in_kind === undefined ? {} : { in_kind: read.in_kind as unknown as JsonValue, in_kind_complete: kinComplete(read) }),
        ...(listed.length ? { candidates: listed as unknown as JsonValue, candidate_count: offered.length, candidates_cut_short: offered.length > listed.length, candidates_are: everything ? texts.candidates_all : texts.candidates_matching } : {}),
      },
    });
  }

  private unreturned(read: ListRead, records: string, members: readonly string[]): string[] {
    if (read.records.length === 0 || !read.complete) return [];
    return members.filter((member) => read.records.every((record) => memberValues(record, records, member).every((value) => value === undefined || value === null)));
  }

  private notReturned(collection: string, records: string, members: readonly string[], read: number, rest = ""): RunStop {
    const names = members.map((member) => shortMember(records, member));
    return new RunStop(stops.member_not_returned, interleave(texts.condition_member_not_returned, [collection, names.join(texts.list_separator), String(read)]) + rest, undefined, undefined, { list: collection, members_not_returned: names, records_read: read });
  }

  private tracksRecordSelection(): boolean {
    return this.plan.set !== undefined && this.fileSet() === undefined && this.goals().some((goal) => goal.effect === effects.write);
  }

  private async select(step: PlanStep, source: IdentitySource, read: ListRead): Promise<Selection> {
    return this.selection(step, source, read, await this.matching(step, source, read), source[KEYS.scope] === listScopes.caller);
  }

  private async matching(step: PlanStep, source: IdentitySource, read: ListRead, given?: readonly SetCondition[], scope?: number): Promise<Matching> {
    const setInput = this.input(step.key);
    const stated: readonly SetCondition[] = given ?? (setInput?.binding?.kind === bindings.set ? setInput.binding.where : []);
    const where = stated.filter((condition) => condition.compare !== compareModes.child_list);
    const keyOf = (condition: SetCondition): string => canonical([step.key, scope ?? null, condition.ref]);
    if (!read.complete) throw this.incomplete(source[KEYS.collection], read);
    const resolved = new Map<string, JsonValue>();
    for (const condition of where.flatMap((entry) => [entry, ...entry.alternatives?.of ?? []])) {
      if (condition.token !== undefined && condition.resource_step !== undefined) {
        const picked = this.token(condition.token, condition.ref, condition.resource_operation ?? "");
        resolved.set(condition.resource_step, picked.value);
        if (!this.run.selections.has(condition.resource_step)) this.run.selections.set(condition.resource_step, chosen(picked));
        continue;
      }
      if (condition.resource_step === undefined) continue;
      const selection = this.run.selections.get(condition.resource_step);
      if (selection !== undefined) resolved.set(condition.resource_step, selection.identities[0]!);
    }
    const unsupplied = (record: unknown): boolean => { const origin = this.origin(record); return origin !== undefined && stated.some((condition) => !origin.members.has(condition.member)); };
    const undecided = read.records.filter(unsupplied).map((record) => recordName(record, source));
    const pending = where.filter((entry) => entry.resource_step !== undefined && !resolved.has(entry.resource_step));
    let records = read.records.filter((record) => !unsupplied(record)).filter((record) => satisfies(record, source[KEYS.records], where.filter((entry) => !pending.includes(entry)), resolved));
    if (pending.length) {
      const perRecord = new Map<unknown, Map<string, JsonValue>>();
      const unread = new Set<SetCondition>();
      for (const condition of pending) {
        const targets = await this.perRecordTargets(source, records, condition, keyOf(condition));
        if (targets === undefined) { unread.add(condition); continue; }
        records = records.filter((record) => targets.has(record));
        for (const [record, target] of targets) perRecord.set(record, new Map([...(perRecord.get(record) ?? resolved), [condition.resource_step!, target]]));
      }
      records = records.filter((record) => satisfies(record, source[KEYS.records], where.filter((entry) => !unread.has(entry)), perRecord.get(record) ?? resolved));
    }
    for (const condition of stated) if (condition.compare === compareModes.child_list) records = await this.childMatches(source, records, condition, keyOf(condition));
    this.unreadable(read.records, source[KEYS.records], where);
    for (const condition of stated) {
      this.run.childMatches?.delete(keyOf(condition));
      this.run.recordConditions?.delete(keyOf(condition));
    }
    const member = setInput === undefined ? undefined : this.memberDocument(setInput);
    const selectedBy = where.map((condition) => condition.member);
    const excluded: Excluded[] = [];
    const rules = member?.[KEYS.records];
    for (const [taken, requirement] of [...(rules?.[KEYS.requires] ?? []).map((entry) => [true, entry] as const), ...(rules?.[KEYS.excludes] ?? []).map((entry) => [false, entry] as const)]) {
      const keep = records.filter((record) => accepted(record, source[KEYS.records], requirement, taken));
      const kept = new Set(keep);
      const dropped = records.filter((record) => !kept.has(record));
      if (dropped.length) excluded.push({ member: shortMember(source[KEYS.records], requirement[KEYS.member]), values: requirement[KEYS.values], names: dropped.map((record) => recordName(record, source, selectedBy)), taken, reason: rules![KEYS.reason] });
      records = keep;
    }
    return { records, where, undecided, ...(excluded.length ? { excluded } : {}) };
  }

  private selection(step: PlanStep, source: IdentitySource, read: ListRead, found: Matching, callerScoped: boolean): Selection {
    const { records, where, undecided, excluded } = found;
    const selectedBy = where.map((condition) => condition.member);
    this.unreadableStop(source[KEYS.collection]);
    const unreadable = this.run.unreadable.filter((entry) => entry.count > 0);
    const gone = this.run.gone;
    this.unmatchedValues(source, read, where);
    if (records.length === 0) {
      this.run.selections.set(step.key, { records, identities: [], names: [], read, ...(undecided.length ? { undecided } : {}) });
      const seen = where.filter((condition) => condition.value !== undefined || fragmentSays(condition) !== undefined).map((condition) => {
        const values = [...new Set(read.records.flatMap((record) => memberValues(record, source[KEYS.records], condition.member)).filter((value) => value !== undefined && value !== null).map(String))];
        const member = shortMember(source[KEYS.records], condition.member);
        const plain = typeof condition.value === "string" && condition.compare === compareModes.value && condition.tests === undefined ? normalized(condition.value) : "";
        const holding = plain.length ? values.filter((value) => normalized(value).includes(plain)) : [];
        const fragments = step.list?.[KEYS.conditions].find((entry) => entry[KEYS.member] === condition.member)?.[KEYS.basis] === undefined;
        const hint = holding.length ? interleave(texts.part_of_text, [member, JSON.stringify(condition.value), String(read.records.filter((record) => memberValues(record, source[KEYS.records], condition.member).some((value) => typeof value === "string" && normalized(value).includes(plain))).length)]) + (fragments ? texts.part_of_text_remedy : "") : "";
        const ordered = [...holding, ...values.filter((value) => !holding.includes(value))];
        return hint + (ordered.length ? interleave(texts.values_seen, [member, ordered.slice(0, limits.max_values_seen).join(texts.list_separator)]) : "");
      }).join("");
      const left = (excluded ?? []).map((entry) => texts.sentence_separator + excludedSays(entry)).join("")
        + unreadable.map((entry) => texts.sentence_separator + unreadableSays(entry)).join("") + (gone.length ? texts.sentence_separator + goneSays(gone) : "");
      const lacking = this.unreturned(read, source[KEYS.records], where.filter((condition) => condition.compare !== compareModes.child_list && !absentOnly(condition)).map((condition) => condition.member));
      if (lacking.length) throw this.notReturned(source[KEYS.collection], source[KEYS.records], lacking, read.records.length, (callerScoped ? texts.caller_scope : "") + this.kinSummary(read) + left);
      const none = interleave(texts.empty_set, [source[KEYS.collection]]) + (callerScoped ? texts.caller_scope : "") + this.kinSummary(read) + (undecided.length ? interleave(texts.undecided, [String(undecided.length)]) : "") + left + seen;
      if (this.goals().some((goal) => goal.effect === effects.write)) throw new RunStop(stops.empty_set, none);
      this.run.notes.push(none);
      return { records, identities: [], names: [], read, ...(undecided.length ? { undecided } : {}) };
    }
    return {
      records, identities: records.map((record) => this.bound(record, source[KEYS.records], source[KEYS.identity], step.key) as JsonValue),
      names: records.map((record) => recordName(record, source, selectedBy)), read, ...(excluded === undefined ? {} : { excluded }), ...(undecided.length ? { undecided } : {}),
      ...(unreadable.length ? { unreadable } : {}), ...(gone.length ? { gone: [...gone] } : {}),
    };
  }

  private unmatchedValues(source: IdentitySource, read: ListRead, where: readonly SetCondition[]): void {
    for (const condition of where) {
      const stated = (condition.alternatives?.of ?? []).filter((alternative) => (alternative.value !== undefined || fragmentSays(alternative) !== undefined) && alternative.compare !== compareModes.fixed_values);
      const missing = stated.filter((alternative) => !read.records.some((record) => carried(record, source[KEYS.records], alternative)));
      const groups = [
        { unmatched: missing.flatMap((alternative) => fragmentSays(alternative) ?? []), excluded: texts.exclusion_fragment_unmatched, included: texts.included_fragment_unmatched },
        { unmatched: missing.filter((alternative) => fragmentSays(alternative) === undefined).map((alternative) => JSON.stringify(alternative.value)), excluded: texts.exclusion_unmatched, included: texts.included_unmatched },
      ];
      const member = shortMember(source[KEYS.records], condition.member);
      for (const group of groups.filter((entry) => entry.unmatched.length)) {
        const stop = [source[KEYS.collection], member, group.unmatched.join(texts.list_separator)];
        if (!excludesValues(condition.alternatives?.operator)) { this.run.notes.push(interleave(group.included, stop)); continue; }
        const local = (entry: SetCondition): boolean => entry !== condition && entry.resource_step === undefined && !(entry.alternatives?.of ?? []).some((alternative) => alternative.resource_step !== undefined);
        const others = where.filter(local);
        const meeting = read.records.filter((record) => satisfies(record, source[KEYS.records], others, new Map()));
        const valuesOf = (records: readonly unknown[]): string[] => records.flatMap((record) => memberValues(record, source[KEYS.records], condition.member)).filter((value) => value !== undefined && value !== null).map(String);
        const values = [...new Set([...valuesOf(meeting), ...valuesOf(read.records)])];
        const seen = values.length ? interleave(texts.values_seen, [member, values.slice(0, limits.max_values_seen).join(texts.list_separator)]) : "";
        const scope = where.length > 1 ? interleave(texts.exclusion_scope_others, [String(meeting.length)]) : texts.exclusion_scope_all;
        throw new RunStop(stops.exclusion_unmatched, interleave(group.excluded, [...stop, scope]) + seen);
      }
    }
  }

  private async nestedSelection(inner: string, outer: string): Promise<readonly OuterRecord[] | undefined> {
    const step = this.step(inner);
    const source = step?.source;
    const outerSource = this.step(outer)?.source;
    const selected = this.run.selections.get(outer);
    if (step === undefined || source === undefined || outerSource === undefined || selected === undefined) return undefined;
    const progress: NestedSelectionProgress = this.run.nestedSelection ??= {
      cursor: 0, owners: [], reads: [], readFor: [], found: { records: [], where: [], undecided: [], excluded: [] },
    };
    const { owners, reads, readFor, found } = progress;
    for (; progress.cursor < selected.records.length; progress.cursor += 1) {
      this.workBudget();
      const index = progress.cursor;
      const record = selected.records[index];
      const owner: OuterRecord = { record, identity: selected.identities[index]!, name: selected.names[index] ?? "" };
      let read: ListRead;
      try { read = await this.lookup(step, source, { index, name: owner.name, outer: owner, steps: new Map() }); }
      catch (error) {
        if (this.parentGone(error, owner.name, owner.identity, source[KEYS.collection])) continue;
        if (error instanceof RunStop && error.outcome !== undefined && !pausing.includes(error.reason)) throw new RunStop(error.reason, interleave(texts.nested_read_stopped, [source[KEYS.collection], outerSource[KEYS.collection], owner.name]) + error.detail, undefined, error.outcome, error.facts);
        throw error;
      }
      const matched = await this.matching(step, source, read, undefined, index);
      reads.push(read);
      readFor.push(owner);
      found.where = matched.where;
      for (const name of matched.undecided) found.undecided.push(name);
      for (const excluded of matched.excluded ?? []) found.excluded.push(excluded);
      for (const match of matched.records) { found.records.push(match); owners.push(owner); }
    }
    const kin = reads.flatMap((read) => read.in_kind ?? []);
    const all: ListRead = { records: reads.flatMap((read) => read.records), complete: true, first_page_only: false, pages: reads.reduce((count, read) => count + read.pages, 0), ...(kin.length ? { in_kind: kin } : {}), parents: reads.flatMap((read, index) => read.records.map(() => ({ name: readFor[index]!.name, id: readFor[index]!.identity }))) };
    const excluded = new Map<string, Excluded & { names: string[] }>();
    for (const entry of found.excluded) {
      const key = canonical([entry.member, entry.values, entry.taken, entry.reason]);
      const group = excluded.get(key) ?? { ...entry, names: [] };
      for (const name of entry.names) group.names.push(name);
      excluded.set(key, group);
    }
    const { excluded: _excluded, ...matched } = found;
    this.run.selections.set(inner, this.selection(step, source, all, { ...matched, ...(excluded.size ? { excluded: [...excluded.values()] } : {}) }, source[KEYS.scope] === listScopes.caller || outerSource[KEYS.scope] === listScopes.caller));
    delete this.run.nestedSelection;
    return owners;
  }

  private parentGone(error: unknown, name: string, id: JsonValue, list: string): boolean {
    const outcome = error instanceof RunStop ? error.outcome : undefined;
    if (outcome === undefined || outcome.status !== invoked.failed || !limits.parent_gone.http_statuses.includes(outcome.http_status ?? 0)) return false;
    const code = outcome.error?.[errorMembers.error_code] ?? outcome.error?.[errorMembers.code];
    if (this.run.gone.some((entry) => entry.list === list && entry.id === id)) return true;
    this.run.gone.push({ name, id, list, ...(outcome.http_status === undefined ? {} : { http_status: outcome.http_status }), ...(typeof code === "string" ? { error_code: code } : {}) });
    this.run.notes.push(interleave(texts.parent_gone_note, [name, list, String(outcome.http_status)]));
    return true;
  }

  private unreadable(records: readonly unknown[], address: string, where: readonly SetCondition[]): void {
    for (const condition of where) {
      if (condition.compare !== compareModes.date && condition.compare !== compareModes.number) continue;
      const present = records.flatMap((record) => memberValues(record, address, condition.member)).filter((value) => value !== undefined && value !== null);
      const bad = present.filter((value) => !readable(condition.compare, value));
      const member = shortMember(address, condition.member);
      const known = this.run.unreadable.findIndex((entry) => entry.member === member && entry.compare === condition.compare);
      const before = known < 0 ? undefined : this.run.unreadable[known];
      const entry = { member, compare: condition.compare, count: bad.length + (before?.count ?? 0), present: present.length + (before?.present ?? 0), example: (before?.example ?? bad[0] ?? null) as JsonValue };
      if (known < 0) this.run.unreadable.push(entry); else this.run.unreadable[known] = entry;
    }
  }

  private unreadableStop(collection: string): void {
    const all = this.run.unreadable.find((entry) => entry.count > 0 && entry.count === entry.present);
    if (all !== undefined) throw new RunStop(stops.values_unreadable, interleave(texts.values_unreadable, [all.member, collection, texts.compared_as[all.compare as "date" | "number"], String(all.count), JSON.stringify(all.example)]), undefined, undefined, { member: all.member, compare: all.compare, records: all.count, example: all.example });
  }

  private async recordValues(step: PlanStep, source: IdentitySource, record: unknown): Promise<{ readonly entries: MemberValue[]; readonly values: Record<string, unknown> }> {
    const entries: MemberValue[] = [];
    for (const input of this.plan.inputs) {
      if (input.step !== step.key) continue;
      const value = input.binding?.kind === bindings.record_member ? this.bound(record, source[KEYS.records], input.binding.member, input.ref) : this.resolveBinding(input, input.binding);
      if (value !== undefined) entries.push({ member: input.member, value });
    }
    return { entries, values: assemble(entries, await this.slots(step.operation)) };
  }

  private async childMatches(source: IdentitySource, records: readonly unknown[], condition: SetCondition, key: string): Promise<unknown[]> {
    const child = condition.child;
    const step = child === undefined ? undefined : this.step(child.step);
    const list = step?.list;
    if (child === undefined || step === undefined || list === undefined || list[KEYS.records] !== child.records) throw new RunStop(stops.child_list_unreadable, interleave(texts.child_list_unreadable, [condition.ref]));
    const collection = this.deps.corpus.operation(step.operation)?.path ?? step.operation;
    const saved = this.tracksRecordSelection() ? this.run.childMatches ??= new Map() : undefined;
    const progress: ChildMatchProgress = saved?.get(key) ?? { cursor: 0, kept: [], seen: [], parents: [] };
    saved?.set(key, progress);
    const { kept, seen, parents } = progress;
    if (progress.reported === true) return kept;
    for (; progress.cursor < records.length; progress.cursor += 1) {
      this.workBudget();
      const record = records[progress.cursor];
      const { entries, values } = await this.recordValues(step, source, record);
      let read: ListRead;
      try { read = await this.readList(step.operation, list[KEYS.records], list[KEYS.paging], values, entries); }
      catch (error) {
        const name = recordName(record, source);
        const id = memberValue(record, source[KEYS.records], source[KEYS.identity]) as JsonValue ?? null;
        if (this.parentGone(error, name, id, collection)) continue;
        if (error instanceof RunStop && error.outcome !== undefined && !pausing.includes(error.reason)) {
          throw new RunStop(error.reason, interleave(texts.child_read_stopped, [collection, source[KEYS.collection], name, String(id), error.detail]), undefined, error.outcome, { ...error.facts, list: collection, parent: { name, id } });
        }
        throw error;
      }
      this.unreadable(read.records, list[KEYS.records], child.where);
      const parent = { name: recordName(record, source), id: memberValue(record, source[KEYS.records], source[KEYS.identity]) as JsonValue ?? null };
      for (const result of read.records) {
        seen.push(result);
        parents.push(parent);
      }
      const meeting = child.none === true ? [] : read.records.filter((candidate) => satisfies(candidate, list[KEYS.records], child.where, new Map()));
      const met = child.none === true ? read.records.some((candidate) => satisfies(candidate, list[KEYS.records], child.where, new Map())) : meeting.length > 0;
      if (meeting.length > 0 && record !== null && typeof record === "object") {
        const members = [...new Set([...list[KEYS.show], ...child.where.map((entry) => entry.member)])];
        this.run.matched.set(record, [...(this.run.matched.get(record) ?? []).filter((entry) => entry.list !== step.name), { list: step.name, count: meeting.length, records: meeting.slice(0, limits.max_matched_shown).map((candidate) => recordShow(candidate, list[KEYS.records], members) as JsonObject) }]);
      }
      if (!met && !read.complete) throw this.incomplete(collection, read);
      if (met !== (child.none === true)) kept.push(record);
    }
    const lacking = this.unreturned({ records: seen, complete: true, first_page_only: false, pages: 0 }, list[KEYS.records], child.where.filter((entry) => !absentOnly(entry)).map((entry) => entry.member));
    const before = this.run.childReads.get(step.key);
    this.run.childReads.set(step.key, { step: step.key, reads: records.length + (before?.reads ?? 0), records_read: seen.length + (before?.records_read ?? 0), parents_read: records.length + (before?.parents_read ?? 0), parents_matched: kept.length + (before?.parents_matched ?? 0), records: [...before?.records ?? [], ...seen], parents: [...before?.parents ?? [], ...parents] });
    if (lacking.length) throw this.notReturned(collection, list[KEYS.records], lacking, seen.length);
    progress.reported = true;
    return kept;
  }

  private async perRecordTargets(source: IdentitySource, records: readonly unknown[], condition: SetCondition, key: string): Promise<Map<unknown, JsonValue> | undefined> {
    const step = this.step(condition.resource_step!);
    const resource = step?.source;
    if (step === undefined || resource === undefined) return undefined;
    const saved = this.tracksRecordSelection() ? this.run.recordConditions ??= new Map() : undefined;
    const progress: RecordConditionProgress = saved?.get(key) ?? { cursor: 0, targets: new Map() };
    saved?.set(key, progress);
    const { targets } = progress;
    for (; progress.cursor < records.length; progress.cursor += 1) {
      this.workBudget();
      const record = records[progress.cursor];
      if (memberValues(record, source[KEYS.records], condition.member).every((value) => value === undefined || value === null)) continue;
      const { entries, values } = await this.recordValues(step, source, record);
      const read = this.unique(await this.readList(step.operation, resource[KEYS.records], resource[KEYS.paging], values, entries), resource);
      const spec = step.condition_match ?? {};
      const candidates = lookupCandidates(read.records, resource, spec, await this.narrowing(resource), []);
      if (candidates.length === 0 && !read.complete) throw this.incomplete(resource[KEYS.collection], read);
      if (candidates.length === 0) continue;
      if (candidates.length > 1 || !read.complete) {
        throw new RunStop(stops.record_condition_ambiguous, interleave(texts.record_condition_ambiguous, [recordName(record, source), resource[KEYS.collection], candidates.map((candidate) => recordName(candidate, resource)).join(texts.list_separator)]));
      }
      targets.set(record, memberValue(candidates[0], resource[KEYS.records], resource[KEYS.identity]) as JsonValue);
    }
    return targets;
  }

  private batches(fills: string, selection: Selection, size: number, indices?: readonly number[]): RunItem[] {
    const items: RunItem[] = [];
    for (let start = 0, index = 0; start < selection.records.length; start += size, index += 1) {
      const names = selection.names.slice(start, start + size);
      items.push({ index, name: names.slice(0, limits.max_names).join(texts.list_separator), batch: { records: selection.records.slice(start, start + size), identities: selection.identities.slice(start, start + size), names, ...(indices === undefined ? {} : { indices: indices.slice(start, start + size) }) }, batch_for: fills, steps: new Map() });
    }
    return items;
  }

  private namedItems(): RunItem[] {
    const single: RunItem[] = [{ index: 0, name: "", steps: new Map() }];
    const goal = this.goals()[0];
    if (goal === undefined || this.goals().length !== 1) return single;
    const over: { readonly input: PlanInput; readonly selection: Selection; readonly size: number }[] = [];
    for (const input of this.plan.inputs) {
      if (input.step !== goal.key || input.binding?.kind !== bindings.each) continue;
      const many = this.memberDocument(input)?.[KEYS.many];
      const maxItems = many?.[KEYS.max_items];
      const selection = this.run.selections.get(input.ref);
      if (many === undefined || maxItems === undefined || selection === undefined) continue;
      const shared = this.sharedCount(goal.key, many);
      if (selection.records.length + shared <= maxItems) continue;
      if (maxItems - shared < 1) throw new RunStop(stops.element_limit, interleave(texts.shared_limit_reached, [String(maxItems)]));
      over.push({ input, selection, size: maxItems - shared });
    }
    if (over.length === 0) return single;
    if (over.length > 1) throw new RunStop(stops.element_limit, interleave(texts.element_limit, [String(over[0]!.size), over.map((entry) => entry.input.member).join(texts.list_separator), String(over.reduce((count, entry) => count + entry.selection.records.length, 0))]));
    const [entry] = over;
    return this.batches(entry!.input.ref, entry!.selection, entry!.size);
  }

  private fileSet(): FileSet | undefined {
    const set = this.plan.set;
    const binding = set === undefined ? undefined : this.input(set.ref)?.binding;
    return binding?.kind === bindings.set ? binding.files : undefined;
  }

  private workBudget(): void {
    if (this.signal.aborted) throw this.interrupted();
  }

  private async inventoryFiles(files: FileRun, named: FileSet): Promise<void> {
    const inventory = files.inventory!;
    for (;;) {
      this.workBudget();
      const next = await inventory.scan.next().catch((error: unknown) => {
        throw new RunStop(stops.files_unavailable, error instanceof ApiOperationsError ? error.message : texts.files_unavailable);
      });
      if (next.done) break;
      if (next.value !== undefined && !inventory.found.has(next.value.path)) inventory.found.set(next.value.path, next.value);
    }
    delete files.inventory;
    const paths = [...inventory.found.keys()];
    if ("folder" in named) paths.sort();
    if (paths.length === 0 && this.goals().some((goal) => goal.effect === effects.write)) throw new RunStop(stops.empty_set, texts.no_files);
    const separator = shared.paths.separator;
    const records = paths.map((path) => {
      const at = path.lastIndexOf(separator);
      return { path, name: path.slice(at + separator.length), folder: at < 0 ? "" : path.slice(0, at), bytes: inventory.found.get(path)!.bytes };
    });
    const read = { records, complete: true, first_page_only: false, pages: 0 };
    this.run.selections.set(this.plan.set!.ref, { records, identities: paths, names: paths, read });
    files.totalBytes = records.reduce((total, record) => total + record.bytes, 0);
    this.run.items = records.map((record, index) => ({ index, name: record.path, record, identity: record.path, localFile: inventory.found.get(record.path)!, steps: new Map() }));
    files.phase = phases.review;
  }

  private batchEnd(items: readonly RunItem[], start: number, goals: readonly PlanStep[]): number {
    const { work_bytes, file_overhead_bytes } = limits.file_batch;
    const steps = Math.max(1, goals.filter((goal) => !this.runsOnce(goal.key)).length);
    let work = 0;
    let end = start;
    while (end < items.length) {
      const item = items[end]!;
      const bytes = (item.localFile!.bytes + Buffer.byteLength(item.name) + file_overhead_bytes) * steps;
      if (end > start && work + bytes > work_bytes) break;
      work += bytes;
      end += 1;
    }
    return end;
  }

  private fileStage(named: FileSet): FileRun {
    return this.run.fileRun ??= {
      phase: phases.inventory, inventory: { scan: this.deps.invoker.files(named), found: new Map() },
      cursor: 0, batchEnd: 0, onceDone: false, nextWriteAt: 0, digest: "", totalBytes: 0,
      reviewed: [], approved: new Map(), requestCounts: new Map(), fileSample: [], fileSampleBytes: 0,
    };
  }

  private async walkFiles(named: FileSet): Promise<void> {
    const files = this.fileStage(named);
    if (files.phase === phases.inventory) await this.inventoryFiles(files, named);
    const items = this.run.items!;
    const goals = this.goals();
    const once = this.plan.set?.once?.length && items.length ? this.run.once ??= { index: 0, name: "", steps: new Map() } : undefined;
    this.run.status = statuses.paused;
    this.nextWriteAt = files.nextWriteAt;
    try {
      if (once !== undefined && !files.onceDone) {
        this.workBudget();
        const stalled = await this.walkRange(goals, [once], once, files);
        if (stalled === undefined) return;
        if (files.phase === phases.review && files.reviewed.length) { this.confirmReviewed(files); return; }
        if (files.phase === phases.send) this.assertStageConsumed(files, once, goals, true);
        if (stalled || goals.some((goal) => this.runsOnce(goal.key) && !this.settled(this.held(once, goal.key)))) {
          if (files.phase === phases.send) { clearFileStage(files); throw new RunStop(limits.paused_reason, texts.budget_pause); }
          this.finishWalk(goals, items, true);
          return;
        }
        clearFileStage(files);
        files.onceDone = true;
      }
      while (files.cursor < items.length) {
        if (files.batchEnd <= files.cursor) files.batchEnd = this.batchEnd(items, files.cursor, goals);
        while (files.cursor < files.batchEnd) {
          this.workBudget();
          const item = items[files.cursor]!;
          const stalled = await this.walkRange(goals, [item], once, files);
          if (stalled === undefined) return;
          if (files.phase === phases.send) {
            this.assertStageConsumed(files, item, goals, false);
            if (!stalled) this.compactFileResult(item);
          }
          files.cursor += 1;
        }
      }
      if (files.phase === phases.review) {
        if (files.reviewed.length) { this.confirmReviewed(files); return; }
        this.finishWalk(goals, items, true);
        return;
      }
      if (files.approved.size) throw new RunStop(stops.compose_refused, executionConfig.files.messages.changed);
      if (items.every((item) => goals.every((goal) => this.settled(this.held(item, goal.key))) || this.failedRecord(item))) {
        this.finishWalk(goals, items, false);
        files.approved.clear();
        return;
      }
      clearFileStage(files);
      throw new RunStop(limits.paused_reason, texts.budget_pause);
    } finally {
      files.nextWriteAt = this.nextWriteAt;
      this.clearStoppedFileStage(files);
    }
  }

  private recordOriginProof(record: unknown): unknown {
    const origin = this.origin(record);
    const outside = record !== null && typeof record === "object" ? this.run.unlisted.get(record) : undefined;
    return [origin === undefined ? null : [origin.group, origin.operation, origin.key, origin.writes], outside ?? null];
  }

  private recordTargetProof(item: RunItem): string {
    return digestHex(canonical([
      item.name, item.identity ?? null, item.outer?.identity ?? null, this.recordOriginProof(item.outer?.record),
      item.batch?.identities ?? [], (item.batch?.records ?? [item.record]).map((record) => this.recordOriginProof(record)),
      item.withheld ?? null,
    ]));
  }

  private requestTargetProof(step: string, item: RunItem): string {
    const proof = runningDigest();
    proof.update(Buffer.from(this.recordTargetProof(item)));
    for (const input of this.plan.inputs) {
      if (input.step !== step) continue;
      const ref = input.binding?.kind === bindings.context ? input.binding.ref : input.ref;
      for (const record of this.anchorRecords(ref, item)?.records ?? []) proof.update(Buffer.from(canonical([ref, this.recordOriginProof(record)])));
    }
    return proof.hex();
  }

  private recordProofs(): string {
    const proof = runningDigest();
    for (const [key, selection] of this.run.selections) {
      proof.update(Buffer.from(canonical([key, selection.read.complete])));
      for (const report of selection.read.in_kind ?? []) proof.update(Buffer.from(canonical(report)));
      for (const outside of selection.outside_list ?? []) proof.update(Buffer.from(canonical(outside)));
    }
    for (const key of this.run.kinFailures.keys()) proof.update(Buffer.from(canonical(key)));
    return proof.hex();
  }

  private recordStage(items: readonly RunItem[]): RecordRun {
    const evidence = runningDigest();
    const targetItems = new Map<number, RunItem>();
    let offset = 0;
    for (const item of items) {
      evidence.update(Buffer.from(this.recordTargetProof(item)));
      if (item.batch === undefined) targetItems.set(item.index, item);
      else for (const index of item.batch.indices ?? item.batch.records.map((_, at) => offset + at)) targetItems.set(index, item);
      offset += item.batch?.records.length ?? 1;
    }
    for (const entry of this.run.withheld) evidence.update(Buffer.from(canonical(entry)));
    return { phase: phases.review, cursor: 0, onceDone: false, nextWriteAt: 0, reviewed: [], approved: new Map(), requestCounts: new Map(), digest: "", evidence: evidence.hex(), targetItems, changedItems: new Set() };
  }

  private async walkRecords(items: readonly RunItem[]): Promise<void> {
    const stage = this.run.recordRun ??= this.recordStage(items);
    const goals = this.goals();
    const once = this.plan.set?.once?.length && items.some((item) => item.withheld === undefined) ? this.run.once ??= { index: 0, name: "", steps: new Map() } : undefined;
    this.run.status = statuses.paused;
    this.nextWriteAt = stage.nextWriteAt;
    try {
      for (;;) {
        const onceStage = once !== undefined && !stage.onceDone;
        const current = onceStage ? [once!] : items;
        while (stage.cursor < current.length) {
          this.workBudget();
          const item = current[stage.cursor]!;
          try {
            if (await this.walkRange(goals, [item], once, stage) === undefined) return;
            if (stage.phase === phases.send) {
              this.assertStageConsumed(stage, item, goals, onceStage);
              if (!onceStage && (this.failedRecord(item) || goals.every((goal) => this.settled(this.held(item, goal.key))))) {
                for (const result of item.steps.values()) {
                  delete result.body;
                  delete result.headers;
                }
              }
            }
          } finally { if (!onceStage) stage.changedItems.add(item); }
          stage.cursor += 1;
        }
        this.ownSelections(goals, onceStage ? current : once === undefined ? items : [once, ...items]);
        if (stage.phase === phases.review && stage.reviewed.length) { this.confirmReviewed(stage); return; }
        if (onceStage) {
          const complete = goals.every((goal) => !this.runsOnce(goal.key) || this.settled(this.held(once, goal.key)));
          if (complete || stage.phase === phases.send) {
            clearStage(stage);
            stage.onceDone = complete;
            continue;
          }
        } else if (stage.phase === phases.send && items.some((item) => item.withheld === undefined && !this.failedRecord(item) && goals.some((goal) => !this.settled(this.held(item, goal.key))))) {
          clearStage(stage);
          continue;
        }
        this.finishWalk(goals, items, true);
        stage.approved.clear();
        return;
      }
    } finally {
      stage.nextWriteAt = this.nextWriteAt;
      this.clearStoppedStage(stage);
    }
  }

  private clearStoppedStage(stage: RecordRun): void {
    if ((this.run.status === statuses.failed || this.run.status === statuses.stopped) && this.run.stop?.reason !== stops.failure_limit) clearStage(stage);
  }

  private clearStoppedFileStage(files: FileRun): void {
    if ((this.run.status === statuses.failed || this.run.status === statuses.stopped) && this.run.stop?.reason !== stops.failure_limit) clearFileStage(files);
  }

  private assertStageConsumed(files: ReviewedStage, item: RunItem, goals: readonly PlanStep[], once: boolean): void {
    for (const goal of goals) {
      if (this.runsOnce(goal.key) === once && files.approved.has(goal.key + refSeparator + String(item.index))) throw this.changedReview(goal.key, item);
    }
  }

  private compactFileResult(item: RunItem): void {
    for (const result of item.steps.values()) {
      delete result.body;
      delete result.headers;
      delete result.records;
      if (result.result !== undefined && Buffer.byteLength(JSON.stringify(result.result)) > limits.file_batch.result_bytes) result.result = { result_omitted: true };
      if (result.error !== undefined && Buffer.byteLength(JSON.stringify(result.error)) > limits.file_batch.result_bytes) {
        const error = result.error;
        const message = error[errorMembers.message];
        const detail = error[errorMembers.detail];
        result.error = { [errorMembers.code]: error[errorMembers.code], [errorMembers.error_code]: error[errorMembers.error_code], ...(typeof message === "string" ? { [errorMembers.message]: firstLine(message) } : {}), ...(typeof detail === "string" ? { [errorMembers.detail]: firstLine(detail) } : {}) };
      }
    }
  }

  private confirmReviewed(stage: ReviewedStage): void {
    const expires = this.now() + limits.confirmation_ttl_ms;
    const bound = [this.run.id, this.run.owner, this.plan.plan_sha256, stage.digest, stage.reviewed.length, expires, ...(this.run.recordRun === undefined ? [] : [this.run.recordRun.evidence, this.recordProofs()])];
    const eligible = this.run.recordRun === undefined ? this.run.items?.length ?? 0 : this.run.items?.filter((item) => item.withheld === undefined).length ?? 0;
    const canSkip = this.run.on_failure === undefined && eligible > 1 && stage.reviewed.some((write) => !this.runsOnce(write.step));
    const passing = digestHex(JSON.stringify([...bound, limits.skip_failures.digest_marker]));
    this.run.confirmation = {
      digest: this.run.on_failure === undefined ? digestHex(JSON.stringify(bound)) : passing,
      expires, writes: [], reviewed: stage.reviewed,
      ...(canSkip ? { skip_digest: passing } : {}),
    };
    this.run.status = statuses.needs_confirmation;
  }

  private reviewWrite(write: PendingWrite, item: RunItem, records: boolean): ReviewedWrite {
    const display = write.composed.display;
    const files = filesIn(display.body);
    if (!records && write.composed.review_sha256 === undefined) throw this.changedFile(write.step, item);
    if (!records && write.step === this.plan.set?.step && !files.some((file) => file.file === item.identity && file.bytes === (item.record as { readonly bytes: number }).bytes)) {
      throw this.changedFile(write.step, item);
    }
    const { method, url, headers, body } = display;
    const preview = { ...(body === undefined ? {} : { body }), ...(isObject(headers) && Object.keys(headers).length ? { headers } : {}) };
    const request = {
      method: method as JsonValue, url: url as JsonValue,
      ...(Buffer.byteLength(JSON.stringify(preview)) <= (records ? limits.record_batch.review_preview_bytes : limits.file_batch.review_preview_bytes) ? preview as JsonObject : { preview_omitted: true }),
    };
    return {
      step: write.step, item: write.item, sha256: write.composed.sha256, review_sha256: write.composed.review_sha256 ?? write.composed.sha256,
      request, files, ...(records ? { targetProof: this.requestTargetProof(write.step, item) } : {}), ...(write.after === undefined ? {} : { after: write.after }), ...(write.accepted_only === undefined ? {} : { accepted_only: write.accepted_only }),
    };
  }

  private addReview(stage: ReviewedStage, key: string, write: ReviewedWrite): void {
    stage.reviewed.push(write);
    stage.approved.set(key, write);
    stage.requestCounts.set(write.step, (stage.requestCounts.get(write.step) ?? 0) + 1);
    stage.digest = digestHex(JSON.stringify([stage.digest, key, write.review_sha256, write.after ?? null, ...(write.targetProof === undefined ? [] : [write.targetProof])]));
    const files = this.run.fileRun;
    if (files === undefined) return;
    const max = limits.file_batch.confirmation_files_bytes;
    for (const file of write.files) {
      if (files.fileSampleBytes >= max) break;
      files.fileSampleBytes += Buffer.byteLength(JSON.stringify(file)) + 1;
      if (files.fileSampleBytes < max) files.fileSample.push({ step: write.step, file });
    }
  }

  private changedReview(step: string, item: RunItem): RunStop {
    if (this.run.recordRun === undefined) return this.changedFile(step, item);
    return new RunStop(stops.compose_refused, texts.record_review_changed, undefined, undefined, { operation: this.step(step)?.operation ?? "", record: item.name });
  }

  private changedFile(step: string, item: RunItem): RunStop {
    const operation = this.step(step)?.operation ?? "";
    const message = executionConfig.files.messages.changed;
    return new RunStop(stops.compose_refused, message, undefined, undefined, { operation, record: item.name, error: { [errorMembers.code]: shared.codes.file_changed, [errorMembers.message]: message } });
  }

  private async buildItems(): Promise<RunItem[]> {
    const set = this.plan.set;
    if (set === undefined) return this.namedItems();
    const owners = set.outer === undefined ? undefined : await this.nestedSelection(set.ref, set.outer);
    const selection = this.run.selections.get(set.ref);
    const step = this.step(set.ref);
    if (selection === undefined || step?.source === undefined) return [{ index: 0, name: "", steps: new Map() }];
    const writers = this.goals().filter((goal) => goal.effect === effects.write && !this.runsOnce(goal.key));
    const reasons = selection.records.map((record) => {
      const origin = this.origin(record);
      const refused = origin === undefined ? undefined : writers.find((goal) => !origin.writes.includes(goal.operation));
      return origin === undefined || refused === undefined ? undefined : { found_through: origin.operation, reason: interleave(texts.withheld, [origin.operation, refused.operation]) };
    });
    this.run.withheld = reasons.flatMap((entry, index): Withheld[] => entry === undefined ? [] : [{ name: selection.names[index] ?? "", id: selection.identities[index] ?? null, ...entry }]);
    if (!set.fills) {
      return selection.records.map((record, index) => {
        const owner = owners?.[index];
        const name = selection.names[index] ?? "";
        return { index, name: owner === undefined ? name : interleave(texts.nested_item, [name, owner.name]), record, identity: selection.identities[index]!, ...(owner === undefined ? {} : { outer: owner }), ...(reasons[index] === undefined ? {} : { withheld: reasons[index].reason }), steps: new Map() };
      });
    }
    const input = this.input(set.ref);
    const member = input === undefined ? undefined : this.memberDocument(input);
    const many = member?.[KEYS.many];
    const maxItems = many?.[KEYS.max_items];
    const shared = many === undefined ? 0 : this.sharedCount(set.step, many);
    if (maxItems !== undefined && maxItems - shared < 1) throw new RunStop(stops.element_limit, interleave(texts.shared_limit_reached, [String(maxItems)]));
    const size = maxItems === undefined ? selection.records.length : maxItems - shared;
    const kept = selection.records.map((_, index) => index).filter((index) => reasons[index] === undefined);
    const sendable: Selection = kept.length === selection.records.length ? selection : { ...selection, records: kept.map((index) => selection.records[index]), identities: kept.map((index) => selection.identities[index]!), names: kept.map((index) => selection.names[index] ?? "") };
    return this.batches(set.ref, sendable, size, kept);
  }

  private targetOrigin(goal: PlanStep, item: RunItem): RecordOrigin | undefined {
    for (const input of this.plan.inputs) {
      if (input.step !== goal.key) continue;
      const ref = input.binding?.kind === bindings.context ? input.binding.ref : input.ref;
      for (const record of this.anchorRecords(ref, item)?.records ?? []) {
        const origin = this.origin(record);
        if (origin !== undefined && !origin.writes.includes(goal.operation)) return origin;
      }
    }
    return undefined;
  }

  private parentOnly(path: string, member: string): boolean {
    const readers = planningConfig.readers;
    const address = requestAddress(member);
    if (address === undefined || member.slice(0, member.indexOf(addresses.separator)) !== readers.path_section) return false;
    const segments = path.split(readers.path_separator);
    const at = segments.indexOf(readers.placeholder_open + address.path + readers.placeholder_close);
    const parameter = pattern(readers.parameter_segment);
    return at >= 0 && segments.slice(at + 1).some((segment) => parameter.test(segment));
  }

  private takenRecords(goal: PlanStep, item: RunItem): void {
    for (const input of this.plan.inputs) {
      if (input.step !== goal.key || input.kind !== valueKinds.identity) continue;
      const rules = this.memberDocument(input)?.[KEYS.records];
      const source = this.memberDocument(input)?.[KEYS.source];
      if (rules === undefined || !isIdentitySource(source)) continue;
      const records = this.anchorRecords(input.ref, item)?.records ?? [];
      for (const [taken, requirement] of [...(rules[KEYS.requires] ?? []).map((entry) => [true, entry] as const), ...(rules[KEYS.excludes] ?? []).map((entry) => [false, entry] as const)]) {
        const refused = records.filter((record) => !accepted(record, source[KEYS.records], requirement, taken));
        if (refused.length) throw new RunStop(stops.element_requirement, interleave(taken ? texts.element_requirement : texts.record_not_taken, [shortMember(source[KEYS.records], requirement[KEYS.member]), JSON.stringify(requirement[KEYS.values]), refused.map((record) => recordName(record, source)).join(texts.list_separator), rules[KEYS.reason]]), undefined, undefined, { operation: goal.operation, input: input.ref, basis: rules[KEYS.basis] });
      }
    }
  }

  private unlistedTarget(goal: PlanStep, item: RunItem): void {
    const path = this.deps.corpus.operation(goal.operation)?.path ?? "";
    for (const input of this.plan.inputs) {
      if (input.step !== goal.key || input.kind !== valueKinds.identity || this.parentOnly(path, input.member)) continue;
      const ref = input.binding?.kind === bindings.context ? input.binding.ref : input.ref;
      for (const record of this.anchorRecords(ref, item)?.records ?? []) {
        const report = record !== null && typeof record === "object" ? this.run.unlisted.get(record) : undefined;
        if (report === undefined || report.proven_by.kind === readerKinds.record) continue;
        const recordRead = report.tried.find((entry) => entry.kind === readerKinds.record);
        throw new RunStop(stops.outside_list_target, interleave(texts.outside_list_target, [String(report.id), report.collection, recordRead === undefined ? texts.no_record_read : this.probeText(recordRead), goal.operation]));
      }
    }
  }

  private goals(): PlanStep[] {
    return this.plan.steps.filter((step) => step.role === roles.goal);
  }

  private reviewKey(key: string): string {
    return JSON.stringify([this.run.id, key]);
  }

  private async walk(): Promise<void> {
    const goals = this.goals();
    const items = this.run.items!;
    const once = this.plan.set?.once?.length && items.some((item) => item.withheld === undefined) ? this.run.once ??= { index: 0, name: "", steps: new Map() } : undefined;
    const stalled = await this.walkRange(goals, once === undefined ? items : [once, ...items], once);
    if (stalled === undefined) return;
    this.ownSelections(goals, once === undefined ? items : [once, ...items]);
    this.finishWalk(goals, items, stalled);
  }

  private async walkRange(goals: readonly PlanStep[], items: readonly RunItem[], once: RunItem | undefined, stage?: ReviewedStage): Promise<boolean | undefined> {
    const pending: PendingWrite[] = [];
    let stalled = false;
    const records = this.run.recordRun !== undefined;

    for (const item of items) {
      let held = false;
      for (const [position, goal] of goals.entries()) {
        if (this.runsOnce(goal.key) !== (item === once)) continue;
        if (item.withheld !== undefined && (held || goal.effect === effects.write)) {
          held = true;
          item.steps.set(goal.key, { outcome: outcomes.withheld, note: item.withheld });
          continue;
        }
        const current = item.steps.get(goal.key);
        if (current?.outcome === invoked.completed || current?.outcome === invoked.accepted) continue;
        const key = goal.key + refSeparator + String(item.index);
        if (stage?.phase === phases.review && stage.approved.has(key)) continue;
        if (this.passed(current)) break;
        const earlier = goals.slice(0, position).map((step) => this.held(item, step.key));
        if (earlier.some((result) => result !== undefined && ending.includes(result.outcome)) && !this.tracked(goal)) { this.endRecord(item, texts.after_accepted); break; }
        if (earlier.some((result) => result === undefined || result.outcome !== invoked.completed && result.outcome !== outcomes.awaiting_confirmation && !(result.outcome === invoked.accepted && this.tracked(goal)))) { stalled = true; break; }
        const conditional = goals.slice(0, position).find((step) => this.held(item, step.key)?.outcome === outcomes.awaiting_confirmation);
        if (current?.outcome === invoked.in_progress && current.continuation !== undefined) {
          this.run.in_flight = { item, step: goal.key };
          let outcome: InvocationOutcome;
          try { outcome = await this.deps.invoker.resume(current.continuation, this.context, this.signal, { project: this.run.projection }); }
          finally { delete this.run.in_flight; }
          if (this.unsigned(outcome)) throw this.signInPause(outcome);
          this.record(item, goal, outcome);
          await this.settle(item, goal);
          if (outcome.continuation === undefined) this.deps.invoker.release(current.continuation.composed);
          if (this.ends(goal, outcome)) continue;
          if (outcome.status !== invoked.completed) { if (this.passOver(item, goal, outcome)) break; return; }
          continue;
        }
        if (records && goal.effect === effects.write && stage?.phase === phases.send && !stage.approved.has(key)) {
          if (current?.outcome === outcomes.awaiting_confirmation) throw this.changedReview(goal.key, item);
          stalled = true;
          break;
        }
        if (!await this.lookedUp(goal, item)) { stalled = true; break; }
        let entries: MemberValue[];
        try { entries = this.memberValues(goal.key, item); }
        catch (error) {
          if (error instanceof Waiting) { stalled = true; break; }
          throw error;
        }
        const unplaced: string[] = [];
        const values = assemble(entries, await this.slots(goal.operation), unplaced);
        const misplaced = unplaced.filter((member) => this.plan.inputs.find((input) => input.step === goal.key && input.member === member)?.state !== states.fixed);
        if (misplaced.length) throw new RunStop(stops.value_unplaceable, interleave(texts.value_unplaceable, [[...new Set(misplaced)].join(texts.list_separator), goal.operation]));
        if (item.steps.get(goal.key) === undefined) this.takenRecords(goal, item);
        if (goal.effect === effects.read) {
          if (conditional !== undefined) { stalled = true; break; }
          const list = this.tracked(goal) ? undefined : this.ownList(goal.operation);
          let read: ListRead | undefined;
          this.run.in_flight = { item, step: goal.key };
          try { read = list === undefined ? undefined : await this.readList(goal.operation, list[KEYS.records], list[KEYS.paging], values, entries); }
          catch (error) {
            delete this.run.in_flight;
            if (error instanceof RunStop && error.outcome !== undefined) {
              this.record(item, goal, error.outcome);
              await this.settle(item, goal);
            }
            throw error;
          }
          const whole = read?.records.length;
          if (read !== undefined && goal.own !== undefined && goal.own.where.length > 0) {
            const matched = await this.matching(goal, goal.own.source, read, goal.own.where, item.index);
            const gathered = this.run.ownReads.get(goal.key) ?? new Map<number, OwnRead>();
            gathered.set(item.index, { parent: { name: item.name, id: item.identity ?? null }, read, records: matched.records, undecided: matched.undecided, ...(matched.excluded === undefined ? {} : { excluded: matched.excluded }) });
            this.run.ownReads.set(goal.key, gathered);
            read = { ...read, records: [...matched.records] };
          }
          const shown = read === undefined ? undefined : read.records.map((record) => {
            const view = selectedRecord(record, list![KEYS.records], this.selected(goal));
            const origin = this.origin(record);
            if (origin !== undefined && view !== record && isObject(view)) this.run.origins.set(view, origin);
            return view;
          });
          let outcome: InvocationOutcome;
          try { outcome = read === undefined ? await this.trackedRead(goal, item, values) : this.listOutcome(read, shown!, goal.own !== undefined && goal.own.where.length > 0 ? whole : undefined); }
          finally { delete this.run.in_flight; }
          this.record(item, goal, outcome);
          if (read !== undefined) { const result = item.steps.get(goal.key)!; result.records = shown!; result.list_complete = read.complete; }
          await this.settle(item, goal);
          if (outcome.status !== invoked.completed) { if (this.passOver(item, goal, outcome)) break; return; }
          continue;
        }
        const confirmed = this.run.confirmed.get(key);
        const approved = stage?.phase === phases.send ? stage.approved.get(key) : undefined;
        if (stage?.phase === phases.send && approved === undefined) {
          if (current?.outcome === outcomes.awaiting_confirmation) throw this.changedReview(goal.key, item);
          stalled = true;
          break;
        }
        if (confirmed !== undefined || approved !== undefined) {
          if (conditional !== undefined) { stalled = true; break; }
          if (records) {
            this.unlistedTarget(goal, item);
            if (this.targetOrigin(goal, item) !== undefined) throw this.changedReview(goal.key, item);
          }
          await this.throttle();
          const composed = confirmed?.composed ?? await this.compose(goal.operation, values, item.name, this.reviewKey(key), item.localFile);
          if (approved !== undefined) {
            if ((records ? composed.review_sha256 ?? composed.sha256 : composed.review_sha256) !== approved.review_sha256 || composed.sha256 !== approved.sha256 || records && this.requestTargetProof(goal.key, item) !== approved.targetProof) {
              this.deps.invoker.release(composed);
              throw this.changedReview(goal.key, item);
            }
            if (this.deps.invoker.uncertain(composed, this.context)) {
              this.deps.invoker.release(composed);
              throw new RunStop(stops.uncertain_earlier, uncertainMessage);
            }
            if (this.signal.aborted) {
              this.deps.invoker.release(composed);
              throw this.interrupted();
            }
          }
          const sentBefore = this.run.sent;
          if (approved !== undefined) {
            stage!.approved.delete(key);
            this.run.sent = true;
          }
          let outcome: InvocationOutcome;
          await this.written();
          await this.deps.disk?.progress(this.run.id, { event: disk.events.sending, ...this.placeOf(item, goal), sha256: composed.sha256 });
          this.run.in_flight = { item, step: goal.key };
          try { outcome = await this.deps.invoker.send(composed, this.context, this.signal, { project: this.run.projection }); }
          catch (error) {
            if (approved === undefined) throw error;
            outcome = { status: invoked.uncertain as InvocationStatus, sent: true, error: { [errorMembers.detail]: texts.uncertain } };
          } finally { delete this.run.in_flight; }
          if (this.unsigned(outcome)) {
            if (approved !== undefined) stage!.approved.set(key, approved);
            this.run.sent = sentBefore;
            await this.deps.disk?.progress(this.run.id, { event: disk.events.settled, ...this.placeOf(item, goal), result: { outcome: outcomes.not_sent, note: texts.sign_in_not_sent } });
            throw this.signInPause(outcome);
          }
          this.run.sent = true;
          this.run.confirmed.delete(key);
          if (outcome.continuation === undefined) this.deps.invoker.release(composed);
          if (outcome.retry_after_ms !== undefined) this.nextWriteAt = this.now() + outcome.retry_after_ms;
          this.record(item, goal, outcome);
          await this.settle(item, goal);
          if (outcome.status === invoked.accepted && this.trackedBy(goal) !== undefined || this.ends(goal, outcome)) continue;
          if (outcome.status !== invoked.completed) { if (this.passOver(item, goal, outcome)) break; return; }
          continue;
        }
        this.unlistedTarget(goal, item);
        const foreign = this.targetOrigin(goal, item);
        if (foreign !== undefined) {
          const reason = interleave(texts.withheld, [foreign.operation, goal.operation]);
          this.run.withheld = [{ name: item.name.length ? item.name : String(foreign.key), id: foreign.key, found_through: foreign.operation, reason }];
          item.steps.set(goal.key, { outcome: outcomes.withheld, note: reason });
          throw new RunStop(stops.in_kind_only, reason);
        }
        const composed = await this.compose(goal.operation, values, item.name, stage === undefined ? undefined : this.reviewKey(key), item.localFile);
        if (this.deps.invoker.uncertain(composed, this.context)) {
          this.deps.invoker.release(composed);
          throw new RunStop(stops.uncertain_earlier, uncertainMessage);
        }
        const write: PendingWrite = { step: goal.key, item: item.index, composed, ...(conditional === undefined ? {} : { after: conditional.key }), ...(this.forms.get(goal.operation)?.accepted_only === true && this.trackedBy(goal) === undefined ? { accepted_only: true as const } : {}) };
        if (stage === undefined) pending.push(write);
        else {
          try {
            const reviewed = this.reviewWrite(write, item, records);
            this.addReview(stage, key, reviewed);

          } finally { this.deps.invoker.release(composed); }
        }
        item.steps.set(goal.key, { outcome: outcomes.awaiting_confirmation });
      }
    }
    if (records && stage?.phase === phases.review) {
      const item = items[0]!;
      const rehearsals = goals.flatMap((goal) => {
        const write = this.runsOnce(goal.key) === (item === once) ? stage.approved.get(goal.key + refSeparator + String(item.index)) : undefined;
        return write === undefined ? [] : [write];
      });
      if (rehearsals.length) await this.rehearse(goals, items, rehearsals);
    }
    if (pending.length) {
      this.ownSelections(goals, items);
      await this.rehearse(goals, items, pending);
      this.confirm(pending);
      return;
    }
    return stalled;
  }

  private finishWalk(goals: readonly PlanStep[], items: readonly RunItem[], stalled: boolean): void {
    const active = items.filter((item) => item.withheld === undefined);
    if (this.run.withheld.length && active.length === 0) {
      this.run.status = statuses.stopped;
      this.run.stop = { reason: stops.in_kind_only, detail: interleave(texts.withheld_all, [String(this.run.withheld.length)]) };
      return;
    }
    const done = active.every((item) => goals.every((goal) => this.settled(this.held(item, goal.key))));
    const failed = active.filter((item) => this.failedRecord(item));
    if (!done && failed.length) {
      this.run.status = statuses.failed;
      this.run.stop = { reason: stops.records_failed, detail: interleave(texts.records_failed, [String(failed.length), String(active.length)]) };
      return;
    }
    this.run.status = done ? statuses.completed : statuses.stopped;
    const unfollowed = active.filter((item) => goals.some((goal) => ending.includes(this.held(item, goal.key)?.outcome ?? "")) && !goals.every((goal) => this.settled(this.held(item, goal.key))));
    if (!done && unfollowed.length) this.run.stop = { reason: stops.steps_after_accepted, detail: interleave(texts.steps_after_accepted, [String(unfollowed.length), String(active.length)]) };
    else if (!done && stalled) this.run.stop = { reason: stops.stalled, detail: texts.not_sent };
  }

  private ownSelections(goals: readonly PlanStep[], items: readonly RunItem[]): void {
    for (const goal of goals) {
      const gathered = this.run.ownReads.get(goal.key);
      if (goal.own === undefined || gathered === undefined) continue;
      const due = items.filter((item) => item.withheld === undefined && this.runsOnce(goal.key) === (item === this.run.once));
      const every = due.every((item) => gathered.has(item.index));
      const reads = [...gathered.values()];
      const kin = reads.flatMap((entry) => entry.read.in_kind ?? []);
      const all: ListRead = {
        records: reads.flatMap((entry) => entry.read.records), complete: reads.every((entry) => entry.read.complete), first_page_only: reads.some((entry) => entry.read.first_page_only),
        pages: reads.reduce((count, entry) => count + entry.read.pages, 0), ...(kin.length ? { in_kind: kin } : {}),
        ...(due.length > 1 ? { parents: reads.flatMap((entry) => entry.read.records.map(() => entry.parent)) } : {}),
      };
      const excluded = reads.flatMap((entry) => entry.excluded ?? []);
      const found: Matching = { records: reads.flatMap((entry) => entry.records), where: goal.own.where.filter((condition) => condition.compare !== compareModes.child_list), undecided: reads.flatMap((entry) => entry.undecided), ...(excluded.length ? { excluded } : {}) };
      if (!every && found.records.length === 0) continue;
      try { this.run.selections.set(goal.key, this.selection(goal, goal.own.source, all, found, false)); }
      catch (error) {
        if (!(error instanceof RunStop) || every) throw error;
      }
    }
  }

  private ownList(operation: string): ListEntry | undefined {
    const loaded = this.deps.corpus.valueSource(operation);
    const lists = isLoaded(loaded) ? loaded.document[KEYS.lists] ?? [] : [];
    return lists.length === 1 ? lists[0] : undefined;
  }

  private selected(goal: PlanStep): readonly string[] {
    const select = this.run.projection[argumentNames.select];
    const stated = Array.isArray(select) ? select.filter((path): path is string => typeof path === "string") : [];
    const selectable = this.forms.get(goal.operation)?.selectable;
    return selectable === undefined ? stated : resolveSelect(selectable, stated).paths;
  }

  private listOutcome(read: ListRead, records: readonly unknown[], whole?: number): InvocationOutcome {
    const asked = this.run.projection[argumentNames.max_items];
    const shown = typeof asked === "number" ? asked : limits.read_default_limit;
    return { status: invoked.completed as InvocationStatus, sent: true, complete: read.complete, result: { records: records.slice(0, shown) as JsonValue, total: read.records.length, ...(whole === undefined ? {} : { records_read: whole }), ...(records.length > shown ? { records_listed: shown, rest: interleave(texts.records_rest, [String(shown), String(records.length), String(shown)]) } : {}), list_complete: read.complete, ...(read.first_page_only ? { first_page_only: true } : {}), ...(read.in_kind === undefined ? {} : { in_kind: read.in_kind as unknown as JsonValue, in_kind_complete: kinComplete(read), in_kind_only: read.records.filter((record) => this.origin(record) !== undefined).length }) } };
  }

  private tracked(goal: PlanStep): boolean {
    return this.plan.inputs.some((input) => input.step === goal.key && input.binding?.kind === bindings.hand_over && input.binding.state !== undefined);
  }

  private trackedBy(producer: PlanStep): PlanStep | undefined {
    const consumer = this.plan.inputs.find((input) => input.binding?.kind === bindings.hand_over && input.binding.step === producer.key && input.binding.state !== undefined);
    return consumer === undefined ? undefined : this.step(consumer.step);
  }

  private async trackedRead(goal: PlanStep, item: RunItem, values: Record<string, unknown>): Promise<InvocationOutcome> {
    const tracking = this.plan.inputs.find((input) => input.step === goal.key && input.binding?.kind === bindings.hand_over && input.binding.state !== undefined && this.held(item, input.binding.step)?.outcome === invoked.accepted);
    const state = tracking?.binding?.kind === bindings.hand_over ? tracking.binding.state : undefined;
    if (tracking === undefined || state === undefined || tracking.binding?.kind !== bindings.hand_over) return this.read(goal.operation, values, true);
    const producer = tracking.binding.step;
    const poll = state[KEYS.operation] === goal.operation ? values : await this.stateValues(state, producer, item);
    for (;;) {
      const outcome = await this.read(state[KEYS.operation], poll, state[KEYS.operation] === goal.operation);
      if (outcome.status !== invoked.completed) return outcome;
      const value = readPath(outcome.body, state[KEYS.member].slice(state[KEYS.member].indexOf(addresses.separator) + addresses.separator.length).split(addresses.member_separator));
      if (state[KEYS.succeeded].some((entry) => entry === value)) {
        const result = this.held(item, producer);
        if (result !== undefined) result.outcome = invoked.completed;
        return state[KEYS.operation] === goal.operation ? outcome : this.read(goal.operation, values, true);
      }
      if (state[KEYS.failed].some((entry) => entry === value)) return { status: invoked.failed as InvocationStatus, sent: true, error: { [errorMembers.detail]: interleave(texts.state_failed, [JSON.stringify(value)]) } };
      if (!state[KEYS.pending].some((entry) => entry === value)) throw new RunStop(stops.state_undetermined, interleave(texts.state_undetermined, [JSON.stringify(value)]));
      await this.sleep(limits.state_poll_delay_ms, this.signal);
    }
  }

  private async stateValues(state: JobState, producer: string, item: RunItem): Promise<Record<string, unknown>> {
    const result = this.held(item, producer);
    const sent = this.memberValues(producer, item);
    const entries: MemberValue[] = [];
    for (const binding of state[KEYS.context]) {
      const at = binding[KEYS.from_producer].indexOf(addresses.separator);
      const section = binding[KEYS.from_producer].slice(0, at);
      const path = binding[KEYS.from_producer].slice(at + addresses.separator.length);
      let value: unknown;
      if (section === addresses.response_section) value = readPath(result?.body, path.split(addresses.member_separator));
      else if (section === addresses.header_section) value = this.locationValue(result?.headers?.[path.toLowerCase()], state[KEYS.operation], binding[KEYS.input]);
      else value = sent.find((entry) => entry.member === binding[KEYS.from_producer])?.value;
      if (value === undefined || value === null) throw new RunStop(stops.state_inputs_unbound, interleave(texts.state_inputs_unbound, [producer, state[KEYS.operation]]));
      entries.push({ member: binding[KEYS.input], value });
    }
    return assemble(entries, await this.slots(state[KEYS.operation]));
  }

  private async throttle(): Promise<void> {
    const wait = this.nextWriteAt - this.now();
    if (wait <= 0) return;
    if (this.run.fileRun === undefined && this.run.recordRun === undefined || this.run.notes.length < limits.max_names) this.run.notes.push(interleave(texts.throttled_pause, [String(wait)]));
    try { await this.sleep(wait, this.signal); }
    catch (error) {
      if ((this.run.fileRun !== undefined || this.run.recordRun !== undefined) && this.signal.aborted) throw this.interrupted();
      throw error;
    }
  }

  private record(item: RunItem, goal: PlanStep, outcome: InvocationOutcome): void {
    const reader = outcome.status === invoked.accepted ? this.deps.corpus.readOnPath?.(goal.operation) : undefined;
    const location = outcome.headers?.[headerNames.location];
    const located = outcome.status === invoked.accepted && location !== undefined ? this.deps.corpus.readAt?.(location) : undefined;
    const reads = located !== undefined ? interleave(texts.accepted_read_at, [located.operation.id, located.operation.name, Object.entries(located.values).map(([name, value]) => interleave(texts.accepted_read_value, [name, value])).join(texts.list_separator)]) : reader === undefined ? "" : interleave(texts.accepted_read_from, [reader.id, reader.name]);
    const note = outcome.status === invoked.uncertain ? texts.uncertain : outcome.status === invoked.accepted ? texts.accepted + reads : undefined;
    const carried = this.plan.proposed.some((entry) => entry.content !== undefined && entry.step === goal.key);
    item.steps.set(goal.key, {
      outcome: outcome.status,
      ...(outcome.http_status === undefined ? {} : { http_status: outcome.http_status }),
      ...(outcome.body === undefined ? {} : { body: outcome.body }),
      ...(outcome.headers === undefined ? {} : { headers: outcome.headers }),
      ...(outcome.result === undefined || carried ? {} : { result: outcome.result }),
      ...(outcome.error === undefined ? {} : { error: outcome.error }),
      ...(outcome.continuation === undefined ? {} : { continuation: outcome.continuation }),
      ...(note === undefined ? {} : { note }),
    });
    if (outcome.status === invoked.accepted) this.handleTokens(item, goal);
    if (outcome.status === invoked.completed) this.returned(item, goal);
  }

  private returned(item: RunItem, goal: PlanStep): void {
    const result = item.steps.get(goal.key);
    if (result === undefined) return;
    const values: Returned[] = [];
    for (const input of this.plan.inputs) {
      if (input.binding?.kind !== bindings.hand_over || input.binding.step !== goal.key) continue;
      try {
        const value = this.extract(input, goal.key, input.binding.returns, result);
        if (typeof value === "string" || typeof value === "number") values.push({ ref: input.ref, value });
      } catch { continue; }
    }
    if (values.length) result.returned = values;
  }

  private handleTokens(item: RunItem, goal: PlanStep): void {
    const result = item.steps.get(goal.key);
    if (result === undefined) return;
    const tokens: JsonObject = {};
    for (const input of this.plan.inputs) {
      if (input.binding?.kind !== bindings.hand_over || input.binding.step !== goal.key) continue;
      try {
        const value = this.extract(input, goal.key, input.binding.returns, result);
        tokens[input.ref] = this.issue({ kind: tokenKinds.handle, operation: goal.operation, value: value as JsonValue, name: String(value) });
      } catch { continue; }
    }
    for (const followUp of this.plan.follow_ups) {
      if (followUp.step !== goal.key) continue;
      for (const binding of followUp.result_context) {
        const at = binding[KEYS.from_producer].indexOf(addresses.separator);
        const section = binding[KEYS.from_producer].slice(0, at);
        const path = binding[KEYS.from_producer].slice(at + addresses.separator.length);
        const value = section === addresses.response_section ? readPath(result.body, path.split(addresses.member_separator))
          : section === addresses.header_section ? this.locationValue(result.headers?.[path.toLowerCase()], followUp.result_operation, binding[KEYS.input]) : undefined;
        if (value === undefined || value === null) continue;
        tokens[followUp.result_operation + refSeparator + binding[KEYS.input]] = this.issue({ kind: tokenKinds.handle, operation: goal.operation, value: value as JsonValue, name: String(value) });
      }
    }
    if (Object.keys(tokens).length) result.handle_tokens = tokens;
  }

  private ends(goal: PlanStep, outcome: InvocationOutcome): boolean {
    return goal.effect === effects.write && ending.includes(outcome.status) && this.trackedBy(goal) === undefined;
  }

  private settled(result: StepResult | undefined): boolean {
    return result !== undefined && (result.outcome === invoked.completed || ending.includes(result.outcome));
  }

  private endRecord(item: RunItem, note: string): void {
    this.release(note, item);
    const stage = this.run.fileRun ?? this.run.recordRun;
    if (stage?.phase === phases.send) {
      for (const goal of this.goals()) if (this.runsOnce(goal.key) === (item === this.run.once)) stage.approved.delete(goal.key + refSeparator + String(item.index));
    }
    for (const later of this.goals()) if (!this.runsOnce(later.key) && !item.steps.has(later.key)) item.steps.set(later.key, { outcome: outcomes.not_sent, note });
  }

  private passed(result: StepResult | undefined): boolean {
    return this.run.on_failure !== undefined && result !== undefined && passable.includes(result.outcome);
  }

  private failedRecord(item: RunItem): boolean {
    return [...item.steps.values()].some((result) => this.passed(result));
  }

  private failedInARow(item: RunItem): number {
    const items = this.run.items ?? [];
    let count = 0;
    for (let at = items.indexOf(item); at >= 0; at -= 1) {
      const other = items[at]!;
      if (other.withheld !== undefined) continue;
      if (other.index < (this.run.failure_base ?? 0) || !this.failedRecord(other)) break;
      count += 1;
    }
    return count;
  }

  private passOver(item: RunItem, goal: PlanStep, outcome: InvocationOutcome): boolean {
    if (this.run.on_failure === undefined || !passable.includes(outcome.status) || this.runsOnce(goal.key)) { this.halt(item, goal, outcome); return false; }
    if (this.failedInARow(item) >= limits.skip_failures.max_consecutive) { this.halt(item, goal, outcome, true); return false; }
    this.endRecord(item, texts.record_skipped);
    return true;
  }

  private release(note: string, item?: RunItem): void {
    for (const [key, write] of this.run.confirmed) {
      if (item !== undefined && (write.item !== item.index || this.runsOnce(write.step))) continue;
      this.deps.invoker.release(write.composed);
      this.run.confirmed.delete(key);
    }
    for (const other of item === undefined ? [...this.run.once === undefined ? [] : [this.run.once], ...this.run.items ?? []] : [item]) for (const result of other.steps.values()) if (result.outcome === outcomes.awaiting_confirmation) { result.outcome = outcomes.not_sent; result.note = note; }
  }

  private halt(item: RunItem, goal: PlanStep, outcome: InvocationOutcome, limit = false): void {
    if (outcome.status === invoked.in_progress && (outcome.continuation !== undefined || goal.effect === effects.read)) {
      this.run.status = statuses.paused;
      this.run.stop = { reason: outcome.status, detail: goal.key };
      return;
    }
    this.run.status = outcome.status === invoked.failed || outcome.status === invoked.refused ? statuses.failed : statuses.stopped;
    const where = item.name.length ? interleave(texts.step_item, [goal.key, item.name]) : goal.key;
    this.run.stop = limit ? { reason: stops.failure_limit, detail: interleave(texts.failure_limit, [String(limits.skip_failures.max_consecutive), where]) } : { reason: outcome.status, detail: where };
    this.release(limit ? limitNote : texts.not_sent);
  }

  private confirm(pending: readonly PendingWrite[]): void {
    const outside = [...this.run.selections.values()].flatMap((selection) => selection.outside_list ?? []).map((entry) => [entry.list, entry.id, entry.proven_by.operation]);
    const bound = [this.run.id, this.run.owner, this.run.plan.plan_sha256, pending.map((write) => [write.step, write.item, write.composed.sha256, write.after ?? null]), this.run.withheld.map((entry) => entry.id), [...this.run.kinFailures.keys()].sort(), ...(outside.length ? [outside] : [])];
    const passes = this.run.on_failure !== undefined;
    const passing = digestHex(JSON.stringify([...bound, limits.skip_failures.digest_marker]));
    const offered = !passes && pending.some((write) => !this.runsOnce(write.step)) && (this.run.items ?? []).filter((item) => item.withheld === undefined).length > 1;
    this.run.confirmation = { digest: passes ? passing : digestHex(JSON.stringify(bound)), expires: this.now() + limits.confirmation_ttl_ms, writes: pending, ...(offered ? { skip_digest: passing } : {}) };
    this.run.status = statuses.needs_confirmation;
  }
}

export function createRunner(deps: RunnerDependencies): Runner {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? defaultSleep;
  async function plan(request: JsonObject): Promise<{ readonly plan: Plan; readonly request: ReturnType<typeof parsePlanRequest> }> {
    const parsed = parsePlanRequest({ [requestNames.goal]: request[requestNames.goal], ...(request[requestNames.answers] === undefined ? {} : { [requestNames.answers]: request[requestNames.answers] }) });
    return { plan: await buildPlan(deps.corpus, parsed), request: parsed };
  }
  function choose(run: RunState, answers: JsonObject, owner: string): void {
    const picks = Object.entries(parsePlanRequest({ [requestNames.goal]: run.request.goal, [requestNames.answers]: answers }).answers).map(([ref, answer]) => {
      const step = run.plan.steps.find((candidate) => candidate.role === roles.lookup && candidate.serves === ref);
      const token = answer.token === undefined ? undefined : deps.store.resolve(answer.token, owner);
      const asked = run.questions.some((question) => question.ref === ref) && run.plan.inputs.find((input) => input.ref === ref)?.binding?.kind === bindings.select;
      if (step === undefined || !asked || answer.from !== provenances.person || answer.said === undefined || token === undefined || token.kind !== tokenKinds.record || token.operation !== step.operation) refuse(errors.answers_after_writes);
      return { step: step.key, token, pick: { ref, said: answer.said, name: token.name }, kept: { ref, said: answer.said, token: answer.token! } };
    });
    if (run.status !== statuses.needs_answer || !picks.length) refuse(errors.answers_after_writes);
    for (const entry of picks) {
      run.selections.set(entry.step, chosen(entry.token));
      run.chosen.push(entry.pick);
      run.picks.push(entry.kept);
    }
    if (run.fileRun?.phase === phases.review) clearFileStage(run.fileRun);
    if (run.recordRun?.phase === phases.review) clearStage(run.recordRun);
  }

  function fresh(id: string, owner: string, startToken: string | undefined, computed: { readonly plan: Plan; readonly request: ReturnType<typeof parsePlanRequest> }, projection: Readonly<Record<string, unknown>>): RunState {
    return {
      id, owner, ...(startToken === undefined ? {} : { start_token: startToken }), request: computed.request, plan: computed.plan, projection, expires: now() + limits.run_ttl_ms, status: statuses.paused, busy: false,
      reads: new Map(), selections: new Map(), lookups: new Map(), unions: new Map(), childReads: new Map(), ownReads: new Map(), gone: [], unreadable: [], conversions: [], picked: new Map(), matched: new WeakMap(), kinFailures: new Map(), origins: deps.store.origins, unlisted: new WeakMap(), withheld: [], chosen: [], confirmed: new Map(), questions: [], notes: [], sent: false, tokens: new Map(), picks: [],
    };
  }
  const loading = new Map<string, Promise<RunState | undefined>>();
  async function held(id: string, owner: string, context: InvocationContext, signal: AbortSignal): Promise<RunState | undefined> {
    const found = deps.store.run(id, owner);
    if (found !== undefined || deps.disk === undefined) return found;
    const key = JSON.stringify([owner, id]);
    const pending = loading.get(key) ?? load(deps.disk, id, owner, context).finally(() => loading.delete(key));
    loading.set(key, pending);
    return pending;
  }
  async function startedRun(owner: string, startToken: string, context: InvocationContext, signal: AbortSignal): Promise<RunState | undefined> {
    const id = deps.store.started(owner, startToken) ?? (await deps.disk?.records() ?? []).find((record) => record.owner === owner && record.start_token === startToken)?.run_id;
    return id === undefined ? undefined : held(id, owner, context, signal);
  }
  async function load(disk: RunDisk, id: string, owner: string, context: InvocationContext): Promise<RunState | undefined> {
    const saved = await disk.load(id);
    if (saved === undefined || saved.record.owner !== owner) return undefined;
    const { record } = saved;
    const expires = expiresAt(record, now());
    if (expires <= now()) {
      await disk.remove(id);
      return undefined;
    }
    if (!await disk.hold(id)) refuse(errors.run_held_elsewhere);
    try {
      const current = await disk.load(id);
      if (current === undefined) {
        await disk.release(id);
        return undefined;
      }
      return await rebuild(current, id, owner, context, expires);
    }
    catch (error) {
      await disk.release(id);
      throw error;
    }
  }
  async function rebuild(saved: SavedRun, id: string, owner: string, context: InvocationContext, expires: number): Promise<RunState> {
    const { record } = saved;
    for (const [key, token] of Object.entries(saved.tokens)) deps.store.keep(key, token, owner);
    const computed = await plan({ [requestNames.goal]: record.goal, [requestNames.answers]: record.answers as JsonValue });
    const run = fresh(id, owner, record.start_token, computed, record.projection);
    for (const [key, token] of Object.entries(saved.tokens)) run.tokens.set(key, token);
    for (const entry of saved.reads) run.reads.set(entry.key, entry.read);
    if (record.stopped_at !== undefined) run.stopped_at = record.stopped_at;
    if (record.on_failure !== undefined) run.on_failure = record.on_failure;
    if (record.failure_base !== undefined) run.failure_base = record.failure_base;
    const replayed = replay(saved.lines);
    run.sent = replayed.sent;
    if (computed.plan.plan_sha256 !== record.plan_sha256) {
      run.status = statuses.stopped;
      run.stop = { reason: errors.plan_changed.code, detail: errors.plan_changed.message };
      deps.store.adopt(run, expires);
      await persist(run);
      return run;
    }
    for (const kept of record.picks ?? []) {
      const step = run.plan.steps.find((candidate) => candidate.role === roles.lookup && candidate.serves === kept.ref);
      const token = deps.store.resolve(kept.token, owner);
      if (step === undefined || token === undefined) continue;
      run.selections.set(step.key, chosen(token));
      run.chosen.push({ ref: kept.ref, said: kept.said, name: token.name });
      run.picks.push(kept);
    }
    run.busy = true;
    let restored: Restored;
    try { restored = await new Execution(deps, run, context, new AbortController().signal, now, sleep).restore(replayed); }
    finally { run.busy = false; }
    settleLoaded(run, record, replayed, restored);
    deps.store.adopt(run, expires);
    await persist(run);
    return run;
  }
  function settleLoaded(run: RunState, record: RunRecord, replayed: Replayed, restored: Restored): void {
    const stop = record.stop as unknown as RunState["stop"];
    if (ended.includes(record.status)) {
      run.status = record.status as RunState["status"];
      if (stop !== undefined) run.stop = stop;
    } else if (replayed.unsettled.length || replayed.uncertain) {
      run.status = statuses.stopped;
      run.stop = { reason: limits.uncertain_reason, detail: texts.uncertain_restart };
    } else if (restored.status !== undefined && restored.stop !== undefined) {
      run.status = restored.status;
      run.stop = restored.stop;
    } else if (!restored.restored) {
      if (!replayed.sent) return;
      run.status = statuses.stopped;
      run.stop = { reason: limits.records_changed_reason, detail: texts.records_changed };
    }
    else if (record.status === running) run.status = running;
    else if (record.status === statuses.needs_confirmation) {
      if (repeatsPerRecord(run.plan)) run.status = running;
      else {
        run.status = statuses.paused;
        run.stop = { reason: limits.restarted_reason, detail: texts.restarted_confirmation };
      }
    } else {
      run.status = record.status as RunState["status"];
      if (stop !== undefined) run.stop = stop;
      if (record.status === statuses.needs_answer && !run.questions.length) run.questions = (record.questions ?? []) as unknown as RunState["questions"];
    }
  }
  function snapshot(run: RunState): RunRecord {
    const shown = runView(run, deps, now());
    return {
      run_id: run.id, owner: run.owner, ...(run.start_token === undefined ? {} : { start_token: run.start_token }),
      goal: run.request.goal as unknown as JsonValue, answers: run.request.answers as unknown as JsonValue, projection: run.projection as JsonObject,
      plan_sha256: run.plan.plan_sha256, status: run.busy && repeatsPerRecord(run.plan) ? running : run.status, written_at: now(),
      ...(run.stopped_at === undefined ? {} : { stopped_at: run.stopped_at }),
      ...(run.stop === undefined ? {} : { stop: run.stop as unknown as JsonObject }),
      ...(shown.questions === undefined ? {} : { questions: shown.questions }),
      ...(shown.result === undefined ? {} : { result: shown.result }),
      ...(run.picks.length ? { picks: [...run.picks] } : {}),
      ...(run.on_failure === undefined ? {} : { on_failure: run.on_failure }),
      ...(run.failure_base === undefined ? {} : { failure_base: run.failure_base }),
    };
  }
  async function persist(run: RunState): Promise<void> {
    await deps.disk?.record(run.id, () => snapshot(run));
  }
  function stopped(run: RunState): void {
    run.busy = false;
    run.stopped_at = now();
    deps.store.stopped(run.id);
  }
  async function advance(run: RunState, context: InvocationContext, signal: AbortSignal): Promise<JsonObject> {
    if (run.busy) refuse(errors.run_busy);
    run.busy = true;
    try {
      await persist(run);
      await new Execution(deps, run, context, signal, now, sleep).advance();
    } finally { stopped(run); }
    await persist(run);
    return runView(run, deps, now());
  }
  const working = new WorkRegistry();
  function view(run: RunState): JsonObject {
    const shown = runView(run, deps, now());
    return working.holds(run.id) || run.status === running ? { ...shown, status: running, wait_seconds: limits.wait_seconds } : shown;
  }
  function failedWork(run: RunState, error: unknown): void {
    const reason = error instanceof ApiOperationsError ? error.code : errors.work_failed.code;
    const detail = error instanceof ApiOperationsError ? error.message : errors.work_failed.message;
    run.status = statuses.paused;
    run.stop = { reason, detail: texts.work_failed + detail };
  }
  function begin(run: RunState, context: InvocationContext): void {
    run.busy = true;
    run.status = running;
    void working.add(run.id, async (signal) => {
      try {
        await new Execution(deps, run, context, signal, now, sleep).advance();
        while (run.status === statuses.paused && !signal.aborted && resumable(run)) {
          if (run.stop?.reason === followed) await sleep(limits.state_poll_delay_ms, signal);
          await new Execution(deps, run, context, signal, now, sleep).advance();
        }
      } catch (error) {
        if (!signal.aborted) failedWork(run, error);
      } finally {
        if (signal.reason instanceof Cancelled && (!ended.includes(run.status) || run.status === statuses.stopped)) endCancelled(run);
        stopped(run);
        if (!(signal.reason instanceof Closing)) await persist(run);
      }
    });
  }
  function resumable(run: RunState): boolean {
    return run.stop?.reason === limits.paused_reason || run.stop?.reason === followed;
  }
  async function proceed(run: RunState, context: InvocationContext, signal: AbortSignal): Promise<JsonObject> {
    if (!repeatsPerRecord(run.plan)) return advance(run, context, signal);
    if (run.busy) refuse(errors.run_busy);
    begin(run, context);
    await persist(run);
    return view(run);
  }
  function endCancelled(run: RunState): void {
    for (const write of run.confirmation?.writes ?? []) deps.invoker.release(write.composed);
    delete run.confirmation;
    for (const write of run.confirmed.values()) deps.invoker.release(write.composed);
    run.confirmed.clear();
    for (const item of [...run.once === undefined ? [] : [run.once], ...run.items ?? []]) {
      for (const result of item.steps.values()) {
        if (result.outcome === outcomes.awaiting_confirmation || result.outcome === outcomes.not_sent && result.note === texts.not_sent) { result.outcome = outcomes.not_sent; result.note = texts.not_sent_cancelled; }
      }
    }
    if (run.fileRun !== undefined) clearFileStage(run.fileRun);
    if (run.recordRun !== undefined) clearStage(run.recordRun);
    delete run.nestedSelection;
    delete run.childMatches;
    delete run.recordConditions;
    delete run.offsetReads;
    delete run.in_flight;
    run.questions = [];
    run.status = statuses.stopped;
    run.stop = { reason: limits.cancelled_reason, detail: texts.cancelled };
  }
  async function cancel(run: RunState): Promise<JsonObject> {
    if (working.holds(run.id)) {
      await working.abort(run.id, new Cancelled());
      return view(run);
    }
    if (run.busy || ended.includes(run.status)) return view(run);
    endCancelled(run);
    await persist(run);
    return view(run);
  }
  return Object.freeze({
    async handle(request: JsonObject, context: InvocationContext, signal: AbortSignal): Promise<JsonObject> {
      const owner = ownerKey(context);
      const runId = request[toolArguments.run_id];
      if (typeof runId !== "string") {
        if (typeof request[toolArguments.plan_sha256] !== "string" || request[requestNames.goal] === undefined) refuse(errors.request_invalid);
        const startToken = request[toolArguments.start_token];
        if (startToken !== undefined && (typeof startToken !== "string" || startToken.length === 0)) refuse(errors.request_invalid);
        const repeated = startToken === undefined ? undefined : await startedRun(owner, startToken, context, signal);
        if (repeated !== undefined) return view(repeated);
        const computed = await plan(request);
        if (computed.plan.plan_sha256 !== request[toolArguments.plan_sha256]) refuse(errors.plan_changed);
        if (!computed.plan.runnable) refuse(errors.not_runnable);
        const projection: Record<string, unknown> = {};
        for (const key of projectionKeys) if (request[key] !== undefined) projection[key] = request[key];
        const selecting = projection[argumentNames.select];
        if (Array.isArray(selecting)) {
          const stated = selecting.filter((path): path is string => typeof path === "string");
          const returned = new Set<string>();
          let known = true;
          for (const step of computed.plan.steps) {
            if (step.role !== roles.goal) continue;
            const selectable = (await deps.corpus.form(step.operation)).selectable;
            if (selectable === undefined) known = false;
            else for (const path of selectable) returned.add(path);
          }
          const unknown = known ? resolveSelect([...returned], stated).unknown : [];
          if (unknown.length) {
            const listed = [...returned].slice(0, errors.select_unknown.max_listed);
            const more = returned.size > listed.length ? interleave(errors.select_unknown.more, [String(returned.size - listed.length)]) : "";
            throw new ApiOperationsError(errors.select_unknown.code, interleave(errors.select_unknown.parts, [unknown.map((name) => JSON.stringify(name)).join(texts.list_separator), listed.join(texts.list_separator) + more]));
          }
        }
        const earlier = startToken === undefined ? undefined : await startedRun(owner, startToken, context, signal);
        if (earlier !== undefined) return view(earlier);
        const run = deps.store.create(owner, (id) => fresh(id, owner, startToken, computed, projection));
        await deps.disk?.hold(run.id);
        return proceed(run, context, signal);
      }
      const run = await held(runId, owner, context, signal);
      if (run === undefined) refuse(errors.run_unknown);
      const modes = runModes.filter((key) => request[key] !== undefined);
      if (modes.length !== 1) refuse(errors.request_invalid);
      if (request[modeNames.read] !== undefined) return runView(run, deps, now(), request[modeNames.read]);
      if (request[modeNames.status] !== undefined) {
        if (run.status === running && !run.busy) {
          begin(run, context);
          await persist(run);
        }
        return view(run);
      }
      if (request[modeNames.cancel] !== undefined) return cancel(run);
      if (run.busy) refuse(errors.run_busy);
      const answers = request[requestNames.answers];
      if (answers !== undefined) {
        if (!isObject(answers)) refuse(run.sent ? errors.answers_after_writes : errors.request_invalid);
        if (run.sent) {
          choose(run, answers, owner);
          return proceed(run, context, signal);
        }
        const merged: Record<string, unknown> = { ...run.request.answers as unknown as Record<string, unknown>, ...answers };
        run.busy = true;
        const computed = await plan({ [requestNames.goal]: run.request.goal as unknown as JsonValue, [requestNames.answers]: merged as JsonObject }).finally(() => { run.busy = false; });
        for (const item of [...run.once === undefined ? [] : [run.once], ...run.items ?? []]) {
          for (const result of item.steps.values()) if (result.continuation !== undefined) deps.invoker.release(result.continuation.composed);
        }
        run.request = computed.request;
        run.plan = computed.plan;
        run.selections = new Map();
        run.withheld = [];
        delete run.items;
        delete run.once;
        for (const write of run.confirmation?.writes ?? []) deps.invoker.release(write.composed);
        delete run.confirmation;
        delete run.on_failure;
        for (const write of run.confirmed.values()) deps.invoker.release(write.composed);
        run.confirmed.clear();
        delete run.fileRun;
        delete run.recordRun;
        delete run.nestedSelection;
        delete run.childMatches;
        delete run.recordConditions;
        delete run.offsetReads;
        delete run.discarded;
        delete run.failure_base;
        delete run.stop;
        if (!computed.plan.runnable) {
          run.status = statuses.needs_answer;
          run.questions = [...computed.plan.questions];
          await persist(run);
          return runView(run, deps, now());
        }
        return proceed(run, context, signal);
      }
      if (request[modeNames.discard] !== undefined) {
        const confirmation = run.confirmation;
        if (run.status !== statuses.needs_confirmation || confirmation === undefined) throw new ApiOperationsError(errors.not_waiting.code, interleave(errors.not_waiting.parts, [run.status]));
        for (const write of confirmation.writes) deps.invoker.release(write.composed);
        delete run.confirmation;
        for (const item of [...run.once === undefined ? [] : [run.once], ...run.items ?? []]) for (const result of item.steps.values()) if (result.outcome === outcomes.awaiting_confirmation) { result.outcome = outcomes.not_sent; result.note = texts.discarded_note; }
        run.status = statuses.stopped;
        run.discarded = confirmation.reviewed?.length ?? confirmation.writes.length;
        if (run.fileRun !== undefined) clearFileStage(run.fileRun);
        if (run.recordRun !== undefined) clearStage(run.recordRun);
        run.stop = { reason: limits.discarded_reason, detail: run.sent ? texts.discarded_after_writes : texts.discarded };
        await persist(run);
        return runView(run, deps, now());
      }
      const confirmed = request[modeNames.confirm];
      if (confirmed !== undefined) {
        const confirmation = run.confirmation;
        const passing = confirmation?.skip_digest !== undefined && confirmation.skip_digest === confirmed;
        if (run.status !== statuses.needs_confirmation || confirmation === undefined || !passing && confirmation.digest !== confirmed || confirmation.expires <= now()) refuse(errors.confirm_mismatch);
        if (passing) run.on_failure = codes.on_failure.skip;
        if (confirmation.reviewed !== undefined) {
          const stage = (run.fileRun ?? run.recordRun)!;
          stage.phase = phases.send;
          stage.cursor = 0;
          stage.reviewed = [];
          if (run.fileRun !== undefined) {
            run.fileRun.batchEnd = 0;
            run.fileRun.fileSample.length = 0;
          }
        }
        for (const write of confirmation.writes) run.confirmed.set(write.step + refSeparator + String(write.item), write);
        delete run.confirmation;
        return proceed(run, context, signal);
      }
      if (run.status === statuses.needs_confirmation && run.confirmation !== undefined && run.confirmation.expires <= now()) {
        for (const write of run.confirmation.writes) deps.invoker.release(write.composed);
        delete run.confirmation;
        if (run.fileRun !== undefined) clearFileStage(run.fileRun);
        if (run.recordRun !== undefined) clearStage(run.recordRun);
        return proceed(run, context, signal);
      }
      if (run.stop?.reason === stops.failure_limit) {
        const unsent = [...run.items ?? []].filter((item) => [...item.steps.values()].some((result) => result.outcome === outcomes.not_sent && result.note === limitNote));
        if (unsent.length === 0 && !(run.fileRun ?? run.recordRun)?.approved.size) throw new ApiOperationsError(errors.not_waiting.code, interleave(errors.not_waiting.parts, [run.status]));
        for (const item of unsent) for (const [key, result] of item.steps) if (result.outcome === outcomes.not_sent && result.note === limitNote) item.steps.delete(key);
        if (run.fileRun !== undefined) {
          run.failure_base = run.fileRun.cursor + 1;
          clearFileStage(run.fileRun);
        } else if (run.recordRun !== undefined) {
          run.failure_base = run.recordRun.cursor + 1;
          clearStage(run.recordRun);
        } else run.failure_base = Math.min(...unsent.map((item) => item.index));
        return proceed(run, context, signal);
      }
      if (run.status !== statuses.paused) throw new ApiOperationsError(errors.not_waiting.code, interleave(errors.not_waiting.parts, [run.status]));
      return proceed(run, context, signal);
    },
    idle: () => working.idle(),
    close: () => {
      working.abortAll(new Closing());
      void working.idle().then(() => deps.disk?.releaseAll()).catch(() => undefined);
    },
  });
}

export type { Answer };
