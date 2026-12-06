import { evidenceMembers, fallbackEvidence } from "./condition-evidence.js";
import { evaluateChildren } from "./child-selection.js";
import { conditionLeaves, conditionMembers } from "../planning/where.js";
import { jointCollectionItems } from "./joint-collections.js";
import { kinSummary, matchQuestion, probeText, statusText } from "./match-question.js";
import { canonicalJson } from "@spotultra/server-core";
import { appliesToItem, choiceItem, choiceScope, resultItem, sourceRef, progressPlace, targetScope, recordOrigin, recordDigest, runsOnce, planStep } from "./run-facts.js";
import { selectSpec } from "../planning/identity-inputs.js";
import { likelyValues } from "../planning/words.js";
import { RunStop, Cancelled, refuse } from "./run-errors.js";
import { KEYS, catalogConfig, compareModes, executionConfig, interleave, isIdentitySource, isLoaded, isObject, memberName, pattern, readPath, recordMemberPath, requestAddress, resolveSelect, selectedRecord, shared, shortMember, slotKeyOf, slotKeysWithin, sourcesConfig, type ComposedInvocation, type ContentCarry, type FileSet, type IdentitySource, type InvocationContext, type InvocationOutcome, type InvocationStatus, type JobState, type JsonObject, type JsonValue, type KinRead, type ListEntry, type LocalFile, type ManyInput, type Paging, type ReadStop, type RecordRequirement, type Sleep } from "@spotultra/server-core";
import { listLabel, absentOnly, bindings, readerKinds, roles, states, valueKinds, excludesValues, fragmentSays, goalsBefore, readPrerequisites, normalized, readable, typedMatch, type Answer, type Question, type SelectSpec, type Binding, type Plan, type PlanSet, type PlanInput, type PlanningForm, type PlanStep, type SetCondition } from "../planning/index.js";
import type { UnlistedProbe } from "../planning/index.js";
import { listScopes, pagingModes } from "./codes.js";
import { runsConfig } from "./config.js";
import { type Narrowing, recordShow, suppliedMember, selectionTruth, carried, convertedSays, equalValue, excludedSays, goneSays, identityOf, kinComplete, unreadableSays, lookupCandidates, memberValue, memberValues, recordIdentity, recordName, recordsOf, satisfies } from "./match.js";
import type { ProgressLine } from "./disk.js";
import { settledResult, type Replayed } from "./replay.js";
import type { UnverifiedLookup, ChildMatchProgress, Excluded, FileRun, KinFailure, KinReport, ListRead, NestedSelectionProgress, OffsetReadProgress, OwnRead, OuterRecord, OutsideList, PendingWrite, ProbeRead, RecordConditionProgress, RecordOrigin, RecordRun, Returned, ReviewedStage, ReviewedWrite, RunItem, RunState, Selection, StepResult, Withheld } from "./types.js";
import { assemble, FileReference, splitFiles, type MemberValue } from "./values.js";
import { planningConfig } from "../planning/config.js";
import type { RunnerDependencies } from "./runner-types.js";
import { chosen, RunTokens } from "./tokens.js";
import { clearStage, clearFileStage, RunReview } from "./review.js";
import { inventoryFileSelection, inventoryFiles, fileStage, batchEnd } from "./file-inventory.js";

const { codes, disk, limits, members, texts } = runsConfig;
const { addresses } = sourcesConfig;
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
const signInCodes: readonly string[] = [executionConfig.codes.delegated_identity_unavailable];
const pausing: readonly string[] = [limits.paused_reason, ...signInCodes];
const unfitted: readonly string[] = [bindings.value, bindings.file, bindings.files];
const formatNames: Readonly<Record<string, string>> = texts.format_names;
const formatName = (format: string | undefined): string => formatNames[format ?? ""] ?? format ?? "";
const refSeparator = planningConfig.refs.separator;
const uncertainMessage = executionConfig.invoke.uncertain_message;
const passable: readonly string[] = [invoked.failed, invoked.refused];
const ending: readonly string[] = [invoked.accepted];

export interface Restored {
  readonly restored: boolean;
  readonly status?: RunState["status"];
  readonly stop?: NonNullable<RunState["stop"]>;
}

class Waiting {
  constructor(readonly step: string) {}
}

class StandIn {
  constructor(readonly member: string) {}
}

type Resolved = unknown;

interface NestedContext extends RunItem {
  readonly outer: OuterRecord;
  readonly conditionValues: Map<string, JsonValue | undefined>;
  readonly unverified: UnverifiedLookup[];
}

interface Matching {
  readonly unverified?: readonly UnverifiedLookup[];
  readonly records: readonly unknown[];
  readonly where: readonly SetCondition[];
  readonly undecided: readonly string[];
  readonly excluded?: Selection["excluded"];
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

export class Execution {
  private nextWriteAt = 0;
  private readonly tokens: RunTokens;
  private readonly review: RunReview;
  private rehearsing = false;
  private unrehearsed = false;
  private readonly stoodIn = new Set<string>();
  private readonly allowed = new Map<number, readonly JsonValue[]>();
  private readonly relatedEdges = new Set<string>();
  private readonly fileItems = new Map<string, readonly RunItem[]>();
  private readonly waits = new Map<string, readonly string[]>();
  private readonly forms = new Map<string, PlanningForm>();

  constructor(private readonly deps: RunnerDependencies, private readonly run: RunState, private readonly context: InvocationContext, private readonly signal: AbortSignal, private readonly now: () => number, private readonly sleep: Sleep) {
    this.tokens = new RunTokens(deps, run);
    this.review = new RunReview(run, now, (ref, item) => this.anchorRecords(ref, item)?.records ?? []);
  }

  private get plan(): Plan {
    return this.run.plan;
  }

  private async settle(item: RunItem, goal: PlanStep): Promise<void> {
    await this.tokens.written();
    const result = item.steps.get(goal.key);
    if (this.deps.disk === undefined || result === undefined) return;
    const { continuation: _continuation, ...kept } = result;
    await this.deps.disk.progress(this.run.id, { event: disk.events.settled, ...progressPlace(this.run, item, goal.key), result: kept });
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

  private held(item: RunItem | undefined, key: string): StepResult | undefined {
    return resultItem(this.run, item, key)?.steps.get(key);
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
      if ((!waited.length && step.repeat === undefined) || this.selections(step, item).has(step.key) || this.input(step.serves ?? "")?.step !== goal.key) continue;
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
    if (this.run.items === undefined && this.run.nestedSelection === undefined && this.run.childMatches === undefined) { this.run.childReads.clear(); this.run.gone.length = 0; this.run.goneParents = new WeakMap(); this.run.unreadable.length = 0; }
    delete this.run.stop;
    await this.prepare();
    try {
      await this.resolve();
      const named = this.fileSet();
      if (named !== undefined) { await this.walkFiles(named); return; }
      if (this.stagedScopes()) {
        this.run.items ??= [];
        await this.walkOrderedRecords(this.run.items);
        return;
      }
      if (this.run.items === undefined) this.run.items = await this.buildItems();
      if (this.goals().some((goal) => goal.effect === effects.write) && (this.plan.set !== undefined || this.run.items.some((item) => item.batch !== undefined))) {
        await this.walkRecords(this.run.items);
      } else await this.walk();
    } catch (thrown) {
      const error = !(thrown instanceof RunStop) && this.signal.reason instanceof Cancelled ? this.interrupted() : thrown;
      if (!(error instanceof RunStop)) throw error;
      this.halted(error);
      await this.tokens.written();
    }
  }

  async restore(replayed: Replayed): Promise<Restored> {
    await this.prepare();
    try {
      await this.resolve();
      const named = this.fileSet();
      if (named !== undefined) {
        const files = fileStage(this.run, this.deps.invoker, named);
        if (files.phase === phases.inventory) await inventoryFiles(this.run, files, named, this.goals(), () => this.workBudget());
      } else if (this.run.items === undefined) this.run.items = this.stagedScopes() ? [] : await this.buildItems();
      const placed = (line: ProgressLine): RunItem | undefined => {
        if (line.once === true) return this.run.once ??= { index: 0, name: "", steps: new Map() };
        const at = this.run.items?.[line.item];
        if (!at || canonicalJson(targetScope(at) ?? null) !== canonicalJson(line.scope ?? null) || at.name !== line.name || canonicalJson(at.identity ?? null) !== canonicalJson(line.identity ?? null)) return undefined;
        let item = at;
        if ((at.identity ?? null) === null && line.record_digest !== undefined && recordDigest(at.record) !== line.record_digest) {
          const moved = (this.run.items ?? []).filter((candidate) => candidate !== at && candidate.name === line.name && (candidate.identity ?? null) === null && canonicalJson(targetScope(candidate) ?? null) === canonicalJson(line.scope ?? null) && recordDigest(candidate.record) === line.record_digest);
          if (moved.length === 1) item = moved[0]!;
        }
        if (this.run.recheckTargets && progressPlace(this.run, item, line.step).target_digest !== line.target_digest) return undefined;
        return item;
      };
      const restoreResult = (line: ProgressLine): void => {
        const item = placed(line);
        if (!item) return;
        const writes = planStep(this.run, line.step)?.effect === effects.write;
        const result = settledResult(line);
        if (!writes && result.outcome !== invoked.completed) return;
        item.steps.set(line.step, writes && result.outcome === invoked.in_progress ? { ...result, outcome: invoked.uncertain, note: texts.uncertain } : result);
      };
      for (const line of replayed.results.values()) restoreResult(line);
      if (this.stagedScopes()) {
        for (const scope of this.scopes()) {
          if (!this.scopeReady(scope)) break;
          await this.loadScope(scope);
          for (const line of replayed.results.values()) restoreResult(line);
        }
      }
      const lines = [...replayed.results.values(), ...replayed.unsettled];
      if (lines.some((line) => placed(line) === undefined)) throw new RunStop(limits.records_changed_reason, texts.records_changed);
      for (const line of replayed.unsettled) placed(line)!.steps.set(line.step, { outcome: invoked.uncertain, note: texts.uncertain });
    } catch (error) {
      if (!(error instanceof RunStop)) throw error;
      this.halted(error);
      return { restored: false };
    }
    for (const item of [...this.run.once === undefined ? [] : [this.run.once], ...this.run.items ?? []]) {
      for (const [key, result] of item.steps) {
        if (planStep(this.run, key)?.effect !== effects.write) continue;
        const where = item.name.length ? interleave(texts.step_item, [key, item.name]) : key;
        if (result.outcome === invoked.uncertain) return { restored: true, status: statuses.stopped, stop: { reason: limits.uncertain_reason, detail: texts.uncertain_restart } };
        if (passable.includes(result.outcome) && !(this.passed(result) && !runsOnce(this.run, key))) return { restored: true, status: statuses.failed, stop: { reason: result.outcome, detail: where } };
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
      const token = this.run.tokens.get(input.binding.token) ?? this.deps.store.resolve(input.binding.token, this.run.owner);
      const lists = this.deps.corpus.valueSource(source[KEYS.operation]);
      const list = isLoaded(lists) ? (lists.document[KEYS.lists] ?? []).find((entry) => entry[KEYS.records] === source[KEYS.records]) : undefined;
      if (token !== undefined && token.kind === tokenKinds.record) {
        const selection = this.run.recheckTargets && input.binding?.kind === bindings.select ? this.run.selections.get(input.binding.step) : undefined;
        this.run.picked.set(input.ref, { selection: selection ?? chosen(token), source, ...(list === undefined ? {} : { list }) });
      }
    }
    for (const step of this.plan.steps) if (!this.forms.has(step.operation)) this.forms.set(step.operation, await this.deps.corpus.form(step.operation));
  }

  private async resolve(required?: ReadonlySet<string>): Promise<void> {
    const nested = new Set<string>();
    for (const set of this.plan.sets ?? (this.plan.set ? [this.plan.set] : [])) {
      if (set.outer) for (const ref of [...(set.ancestors ?? [set.outer]).slice(1), ...(set.collections ?? [set.ref])]) nested.add(ref);
    }
    for (const ref of [...nested]) {
      const binding = this.input(ref)?.binding;
      if (binding?.kind !== bindings.set) continue;
      for (const condition of conditionLeaves(binding.where).flatMap((entry) => [entry, ...entry.alternatives?.of ?? []])) {
        if (condition.resource_step !== undefined) nested.add(condition.resource_step);
      }
    }
    for (const step of this.plan.steps) {
      if (step.role === roles.goal || step.repeat !== undefined || nested.has(step.key) || this.run.selections.has(step.key) || (required ? !required.has(step.key) : this.waited(step).length > 0)) continue;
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
      ...(reviewKey === undefined ? {} : { review: {
        key: reviewKey, state: stage?.preparing?.state ?? {}, signal: this.signal, withinBudget,
        authenticateBlocks: stage === undefined || stage.phase === phases.send,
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

  private bound(record: unknown, records: string, member: string, ref: string): unknown {
    const origin = recordOrigin(this.run, record);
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
    const key = canonicalJson([operation, values]);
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
    const parents = new Map<string, unknown>();
    const fromRecords = fan?.[KEYS.from_records];
    if (fan !== undefined && fromRecords !== undefined) {
      const keep = (value: unknown): void => { const key = this.kinKey(value); if (key !== undefined && !parents.has(key)) parents.set(key, value); };
      for (const record of base.records) keep(memberValue(record, join[KEYS.list][KEYS.records], fromRecords));
      const source = fan[KEYS.and_own_source] === true ? loaded.document[KEYS.members].find((member) => member[KEYS.member] === fan[KEYS.input])?.[KEYS.source] : undefined;
      if (isIdentitySource(source)) {
        const own = await this.kinBase(report, source[KEYS.operation], source[KEYS.records], source[KEYS.paging], []);
        if (own !== undefined && own !== "refused") for (const record of own.records) keep(memberValue(record, source[KEYS.records], source[KEYS.identity]));
      }
    }
    const index = new Map<string, unknown>();
    for (const record of merged) { const key = this.kinKey(memberValue(record, join[KEYS.list][KEYS.records], join[KEYS.list][KEYS.key])); if (key !== undefined) index.set(key, record); }
    const members = new Set(join[KEYS.members].map((member) => member[KEYS.to]));
    const writes = (join[KEYS.writes] ?? []).map((write) => write[KEYS.operation]);
    const matched = new Set<string>();
    let remaining = fan === undefined ? 1 : parents.size;
    for (const value of fan === undefined ? [undefined] : parents.values()) {
      remaining -= 1;
      const inputs = fan === undefined ? fixed : [...fixed, { member: fan[KEYS.input], value }];
      const read = await this.kinBase(report, join[KEYS.with][KEYS.operation], join[KEYS.with][KEYS.records], paging, inputs, fan?.[KEYS.input], value);
      if (read === "refused") { report.skipped = remaining; break; }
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
          if (recordOrigin(this.run, existing) !== undefined || matched.has(key)) continue;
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
    const key = canonicalJson([operation, values]);
    const held = this.run.unions.get(key);
    if (held !== undefined) return held;
    const merged = [...base.records];
    const reports: KinReport[] = [];
    for (const join of joins) reports.push(await this.joinRead(join, base, merged, entries));
    const union: ListRead = { records: merged, complete: base.complete, first_page_only: base.first_page_only, pages: base.pages, in_kind: reports };
    this.run.unions.set(key, union);
    return union;
  }

  private async readBase(operation: string, records: string, paging: Paging, values: Record<string, unknown>): Promise<ListRead> {
    const key = canonicalJson([operation, values]);
    const cached = this.run.reads.get(key);
    if (cached !== undefined) return cached;
    let all: readonly unknown[] = [];
    let complete = true;
    let pages = 0;
    let status: number | undefined;
    let stop: ReadStop | undefined;
    const top = paging[KEYS.top];
    const skip = paging[KEYS.skip];
    if (paging[KEYS.by] === pagingModes.offset && top !== undefined && skip !== undefined) {
      const size = paging[KEYS.page_size] ?? limits.offset_page_size;
      // The first page skips nothing: where the contract does not take a skip of 0, it is left out.
      const zeroRefused = ((await this.deps.corpus.form(operation)).violations?.(skip, 0) ?? []).length > 0;
      const saved = this.tracksRecordSelection() ? this.run.offsetReads ??= new Map() : undefined;
      const progress: OffsetReadProgress = saved?.get(key) ?? { records: [], skip: 0, pages: 0 };
      saved?.set(key, progress);
      for (;;) {
        if (saved !== undefined) this.workBudget();
        const outcome = await this.read(operation, { ...values, ...assemble([{ member: top, value: size }, ...(progress.skip === 0 && zeroRefused ? [] : [{ member: skip, value: progress.skip }])], await this.slots(operation)) }, false);
        if (outcome.status !== invoked.completed) throw this.failure(operation, outcome);
        if (outcome.http_status !== undefined) progress.status = outcome.http_status;
        const page = recordsOf(outcome.body, records) ?? [];
        for (const record of page) progress.records.push(record);
        progress.pages += 1;
        if (page.length < size) break;
        progress.skip += page.length;
      }
      all = progress.records;
      pages = progress.pages;
      status = progress.status;
      saved?.delete(key);
    } else {
      const outcome = await this.read(operation, values, false);
      if (outcome.status !== invoked.completed && outcome.status !== invoked.in_progress) throw this.failure(operation, outcome);
      status = outcome.http_status;
      all = recordsOf(outcome.body, records) ?? [];
      complete = outcome.status === invoked.completed && outcome.complete !== false && paging[KEYS.by] !== pagingModes["first-page-only"];
      pages = outcome.pages ?? outcome.read_stop?.pages ?? 1;
      if (!complete && outcome.read_stop !== undefined) stop = outcome.read_stop;
    }
    const result: ListRead = { records: all, complete, first_page_only: paging[KEYS.by] === pagingModes["first-page-only"], pages, ...(status === undefined ? {} : { http_status: status }), ...(stop === undefined ? {} : { stop }) };
    await this.deps.disk?.read(this.run.id, { key, read: result });
    this.run.reads.set(key, result);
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
    const batch = item?.batches?.get(input.ref) ?? item?.batches?.get(sourceRef(this.run, input.ref));
    if (batch !== undefined) return batch.identities;
    switch (binding.kind) {
      case bindings.value: return binding.value;
      case bindings.token: return this.tokens.token(binding.token, input.ref).value;
      case bindings.file: return new FileReference(binding.path);
      case bindings.files: return binding.paths.map((path) => new FileReference(path));
      case bindings.select: return binding.token === undefined ? this.selectedAt(binding.step, item)?.identities[0] : this.tokens.token(binding.token, input.ref, this.sourceOperation(input)).value;
      case bindings.each: return item?.batch_for === input.ref ? item.batch?.identities : this.selectedAt(input.ref, item)?.identities;
      case bindings.set: {
        if (item === undefined) return undefined;
        if (binding.files !== undefined) return typeof item.identity === "string" ? new FileReference(item.identity) : undefined;
        const parent = this.ancestor(item, binding.step);
        if (parent) return this.memberDocument(input)?.[KEYS.many] === undefined || input.member.includes(addresses.array_marker + addresses.member_separator) ? parent.identity : [parent.identity];
        if (item.setRef !== undefined && sourceRef(this.run, binding.step) !== sourceRef(this.run, item.setRef)) return undefined;
        return item.batch_for === binding.step ? item.batch?.identities : item.identity;
      }
      case bindings.same_as: {
        if (item?.setRef === input.ref) return item.batch?.identities ?? item.identity;
        const target = this.input(binding.ref);
        return target === undefined ? undefined : this.resolveBinding(target, target.binding, item);
      }
      case bindings.context: {
        if (item?.conditionValues?.has(binding.ref)) return item.conditionValues.get(binding.ref);
        const target = this.input(binding.ref);
        if (target !== undefined) return this.resolveBinding(target, target.binding, item);
        return this.selectedAt(binding.ref, item)?.identities[0];
      }
      case bindings.from_record: {
        const file = this.input(sourceRef(this.run, binding.set))?.binding;
        if (file?.kind === bindings.set && file.files !== undefined) {
          const record = this.ancestor(item, binding.set)?.record ?? item?.record;
          return isObject(record) ? record[binding.member] as Resolved : undefined;
        }
        const set = planStep(this.run, sourceRef(this.run, binding.set));
        if (set?.source === undefined) return undefined;
        const owner = this.ancestor(item, binding.set);
        if (owner !== undefined) {
          const value = this.bound(owner.record, set.source[KEYS.records], binding.member, input.ref);
          return this.memberDocument(input)?.[KEYS.many] !== undefined && !input.member.includes(addresses.array_marker + addresses.member_separator) && !Array.isArray(value) ? [value] : value;
        }
        const batch = item?.batches?.get(binding.set) ?? item?.batches?.get(sourceRef(this.run, binding.set));
        const records = batch?.records ?? (item?.batch_for !== undefined && sourceRef(this.run, item.batch_for) === sourceRef(this.run, binding.set) ? item.batch?.records : undefined);
        if (records !== undefined) {
          const values = records.map((record) => this.bound(record, set.source![KEYS.records], binding.member, input.ref));
          if (input.member.includes(addresses.array_marker) || this.memberDocument(input)?.[KEYS.many] !== undefined) return values;
          if (values.some((value) => canonicalJson(value ?? null) !== canonicalJson(values[0] ?? null))) throw new RunStop(stops.value_unplaceable, interleave(texts.value_unplaceable, [input.member, planStep(this.run, input.step)?.operation ?? ""]));
          return values[0];
        }
        return item?.record === undefined ? undefined : this.bound(item.record, set.source[KEYS.records], binding.member, input.ref);
      }

      case bindings.hand_over: return this.withCarried(input, binding.step, binding.carries, this.handedOver(input, binding.step, binding.returns, binding.state, item), item);
      case bindings.same_record: return this.allowedCopy(input, binding.allowed, this.sameRecord(binding.anchor, binding.record_member, item));
      default: return undefined;
    }
  }

  private ancestor(item: RunItem | undefined, ref: string): OuterRecord | undefined {
    for (let owner = item?.outer; owner; owner = owner.outer) if (sourceRef(this.run, owner.ref) === sourceRef(this.run, ref)) return owner;
    return undefined;
  }

  private anchorRecords(anchorRef: string, item?: RunItem): { readonly records: readonly unknown[]; readonly many: boolean } | undefined {
    const batch = item?.batches?.get(anchorRef) ?? item?.batches?.get(sourceRef(this.run, anchorRef));
    if (batch !== undefined) return { records: batch.records, many: true };
    const anchor = this.input(anchorRef);
    const binding = anchor?.binding;
    if (binding === undefined) return undefined;
    if (binding.kind === bindings.same_as) {
      if (item?.setRef === anchorRef) return { records: item.batch?.records ?? (item.record === undefined ? [] : [item.record]), many: item.batch !== undefined };
      return this.anchorRecords(binding.ref, item);
    }
    if (binding.kind === bindings.select) return { records: binding.token === undefined ? this.selectedAt(binding.step, item)?.records.slice(0, 1) ?? [] : [this.tokens.token(binding.token, anchorRef, this.sourceOperation(anchor!)).record], many: false };
    if (binding.kind === bindings.each) return { records: item?.batch_for === anchorRef ? item.batch?.records ?? [] : this.selectedAt(anchorRef, item)?.records ?? [], many: true };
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

  private sameRecord(anchorRef: string, recordMember: string, item?: RunItem): Resolved {
    const found = this.anchorRecords(anchorRef, item);
    const anchor = this.input(anchorRef);
    const stepKey = anchor?.binding?.kind === bindings.set ? anchor.binding.step : anchor?.binding?.kind === bindings.select ? anchor.binding.step : anchorRef;
    const declared = anchor === undefined ? undefined : this.memberDocument(anchor)?.[KEYS.source];
    const records = planStep(this.run, stepKey)?.source?.[KEYS.records] ?? (isIdentitySource(declared) ? declared[KEYS.records] : undefined);
    if (found === undefined || records === undefined) return undefined;
    const values = found.records.map((record) => this.bound(record, records, recordMember, anchorRef));
    return found.many ? values : values[0];
  }

  private handedOver(input: PlanInput, producer: string, returns: string, state: JobState | undefined, item?: RunItem): Resolved {
    const result = this.held(item, producer);
    const saved = result?.returned?.find((entry) => entry.ref === input.ref);
    if (saved !== undefined) return saved.value;
    if (this.rehearsing && (result === undefined || result.outcome === outcomes.awaiting_confirmation)) return new StandIn(input.member);
    if (result === undefined || !(result.outcome === invoked.completed || result.outcome === invoked.accepted && state !== undefined)) throw new Waiting(producer);
    return this.tokens.extract(input, producer, returns, result);
  }

  private withCarried(input: PlanInput, producer: string, carries: readonly ContentCarry[] | undefined, value: Resolved, item?: RunItem): Resolved {
    if (carries === undefined || !isObject(value)) return value;
    let sent: MemberValue[];
    try { sent = this.memberValues(producer, resultItem(this.run, item, producer)); } catch { return value; }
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
    const value = this.forms.get(planStep(this.run, input.step)?.operation ?? "")?.standIn?.(input.member);
    if (value === undefined) this.unrehearsed = true;
    return value;
  }

  private async rehearse(goals: readonly PlanStep[], items: readonly RunItem[], pending: readonly (PendingWrite | ReviewedWrite)[]): Promise<void> {
    for (const item of items) {
      const first = goals.find((goal) => pending.some((write) => write.step === goal.key && write.item === item.index));
      if (first === undefined || item.withheld !== undefined) continue;
      for (const goal of goals.slice(goals.indexOf(first) + 1)) {
        if (goal.effect !== effects.write || item.steps.get(goal.key) !== undefined || runsOnce(this.run, goal.key) !== (item === this.run.once)) continue;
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
        for (const write of pending) (write.item === this.run.once?.index && runsOnce(this.run, write.step) ? this.run.once : this.run.items?.find((candidate) => candidate.index === write.item))?.steps.delete(write.step);
        throw new RunStop(stops.compose_refused, interleave(texts.later_write_refused, [goal.operation, first.operation, item.name.length ? interleave(texts.compose_for_record, [item.name]) : "", this.violationsSay({ ...attempt.error, violations: own })]), undefined, undefined, { operation: goal.operation, after: first.operation, error: { ...attempt.error, violations: own } as JsonObject });
      }
    }
  }

  private fitted(input: PlanInput, value: Resolved): Resolved {
    const fit = this.forms.get(planStep(this.run, input.step)?.operation ?? "")?.fit;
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
    return this.unique(await this.readList(step.operation, source[KEYS.records], source[KEYS.paging], values, entries), source, step);
  }

  private selections(step: PlanStep, item?: RunItem): Map<string, Selection> {
    return step.repeat !== undefined && item !== undefined ? item.selections ??= new Map() : this.run.selections;
  }

  private selectedAt(ref: string, item?: RunItem): Selection | undefined {
    const step = planStep(this.run, ref);
    return step === undefined ? this.run.selections.get(ref) : this.selections(step, item).get(ref);
  }

  private async resolveStep(step: PlanStep, item?: RunItem, correction?: SelectSpec): Promise<void> {
    const source = step.source;
    if (source === undefined) return;
    const served = step.serves === undefined ? undefined : this.input(step.serves);
    const binding = served?.binding;
    const picks = this.run.picks.filter((pick) => pick.ref === step.serves && (step.repeat === undefined ? pick.scope === undefined : item !== undefined && pick.scope === choiceScope(this.run, item, step)));
    const keptPick = binding?.kind === bindings.each ? undefined : picks.at(-1);
    const tokenKey = keptPick?.token ?? (binding?.kind === bindings.select ? binding.token : step.condition_match?.token);
    if (correction === undefined && tokenKey !== undefined && step.repeat === undefined && !this.run.recheckTargets) {
      this.selections(step, item).set(step.key, chosen(this.tokens.token(tokenKey, step.key, step.operation)));
      return;
    }
    const perRecord = this.plan.inputs.some((input) => input.step === step.key && input.binding?.kind === bindings.record_member);
    if (step.role === roles.condition && perRecord) return;
    const read = correction === undefined ? await this.lookup(step, source, item) : (step.repeat !== undefined && item !== undefined ? item.lookups : this.run.lookups)?.get(step.key) ?? await this.lookup(step, source, item);
    (step.repeat !== undefined && item !== undefined ? item.lookups ??= new Map() : this.run.lookups).set(step.key, read);
    if (step.role === roles.selection) { this.selections(step, item).set(step.key, await this.select(step, source, read)); return; }
    const specs: readonly { token?: string; id?: string; match?: Readonly<Record<string, JsonValue>> }[] = correction !== undefined ? [correction] : tokenKey !== undefined ? [{ token: tokenKey }] : binding?.kind === bindings.each ? binding.elements : step.role === roles.condition ? (step.condition_match === undefined ? [] : [step.condition_match]) : binding?.kind === bindings.select ? [binding] : [];
    const consumerMember = served === undefined ? undefined : this.memberDocument(served);
    const matching = await this.recordMatcher(step, source, item);
    const selected: unknown[] = [];
    const outside: OutsideList[] = [];
    for (const selection of specs) {
      const picked = binding?.kind === bindings.each ? picks.findLast((pick) => canonicalJson(pick.selection ?? null) === canonicalJson({ ...(selection.match === undefined ? {} : { match: selection.match }), ...(selection.id === undefined ? {} : { id: selection.id }) })) : undefined;
      const selectedToken = picked?.token ?? selection.token;
      const token = selectedToken === undefined ? undefined : this.tokens.token(selectedToken, step.key, step.operation, this.run.recheckTargets);
      if (token && step.repeat === undefined && !this.run.recheckTargets) { selected.push(token.record); continue; }
      const spec = token === undefined ? selection : { id: String(token.value) };
      const candidates = matching(read.records, spec);
      if (correction === undefined && candidates.length === 0 && spec.id !== undefined && (step.if_unlisted ?? []).length > 0) {
        const accepted = await this.outsideList(step, source, read, spec.id, item);
        selected.push(accepted.record);
        outside.push(accepted.report);
        continue;
      }
      if (candidates.length !== 1 || !read.complete) throw this.matchQuestion(step, source, read, candidates, spec, item);
      selected.push(candidates[0]);
    }
    const consumerMany = consumerMember?.[KEYS.many];
    if (binding?.kind === bindings.each && consumerMany !== undefined) this.checkElements(served!, consumerMany, selected, this.splittable(served!));
    const selection: Selection = {
      records: selected, identities: selected.map((record) => this.bound(record, source[KEYS.records], source[KEYS.identity], step.key) as JsonValue),
      names: selected.map((record) => this.selectedName(record, source)), read, ...(outside.length ? { outside_list: outside } : {}),
    };
    this.selections(step, item).set(step.key, selection);
    if (keptPick && selection.names.length === 1) {
      this.run.chosen = this.run.chosen.map((choice) => choice.ref === keptPick.ref ? { ...choice, name: selection.names[0]! } : choice);
    }
  }

  private async recordMatcher(step: PlanStep, source: IdentitySource, item?: RunItem) {
    const served = step.serves === undefined ? undefined : this.input(step.serves);
    const narrow = await this.narrowing(source);
    const constraints = this.constraints(step, source, item);
    const meanings = served === undefined ? undefined : this.memberDocument(served)?.[KEYS.meanings];
    const fit = served === undefined ? undefined : this.forms.get(planStep(this.run, served.step)?.operation ?? "")?.fit;
    return (records: readonly unknown[], spec: Pick<SelectSpec, "match" | "id">) => lookupCandidates(records, source, spec, narrow, constraints, meanings,
      fit === undefined || served === undefined ? undefined : (value) => typeof value === "string" ? fit(served.member, value).value : value);
  }

  async restoreChoices(question: Question): Promise<Question> {
    const previousRead = question.facts?.read;
    if (question.lookup !== undefined || !isObject(previousRead) || typeof previousRead.step !== "string" || question.facts?.list_complete !== true) return question;
    const step = planStep(this.run, previousRead.step);
    const binding = this.input(question.ref)?.binding;
    if (step?.source === undefined || binding?.kind !== bindings.select && binding?.kind !== bindings.each) return question;
    const item = choiceItem(this.run, question);
    const read = await this.lookup(step, step.source, item);
    const matching = await this.recordMatcher(step, step.source, item);
    const stated = question.facts?.selection_spec;
    const selection = isObject(stated) ? { ...(isObject(stated.match) ? { match: stated.match } : {}), ...(typeof stated.id === "string" ? { id: stated.id } : {}) }
      : binding.kind === bindings.select ? binding : binding.elements[0] ?? {};
    const restored = this.matchQuestion(step, step.source, read, matching(read.records, selection), selection, item, undefined, question);
    await this.tokens.written();
    return restored.question ?? question;
  }

  async expandChoices(question: Question): Promise<Question> {
    const spec = question.lookup;
    const step = spec === undefined ? undefined : planStep(this.run, spec.step);
    if (step?.source === undefined || spec === undefined) refuse(runsConfig.errors.read_invalid);
    await this.prepare();
    const item = choiceItem(this.run, question);
    const read = (step.repeat !== undefined ? item?.lookups : this.run.lookups)?.get(step.key) ?? await this.lookup(step, step.source, item);
    const matching = await this.recordMatcher(step, step.source, item);
    const expanded = this.matchQuestion(step, step.source, read, matching(read.records, spec), spec, item, undefined, question, true);
    await this.tokens.written();
    if (expanded.question === undefined) refuse(runsConfig.errors.read_invalid);
    return { ...question, facts: { ...question.facts, candidates: expanded.question.facts!.candidates! } };
  }

  async clarify(step: PlanStep, ref: string, answer: Answer): Promise<string | undefined> {
    const source = step.source!;
    const spec = selectSpec(ref, answer, source, () => step.list);
    await this.prepare();
    const item = choiceItem(this.run, this.run.questions.find((question) => question.ref === ref));
    try {
      await this.resolveStep(step, item, spec);
    } catch (error) {
      if (!(error instanceof RunStop) || error.question === undefined) throw error;
      this.halted(error);
      await this.tokens.written();
      return undefined;
    }
    const selection = this.selections(step, item).get(step.key);
    this.selections(step, item).delete(step.key);
    if (selection?.identities[0] == null) refuse(runsConfig.errors.answers_after_writes);
    const token = this.tokens.issue({ kind: tokenKinds.record, operation: step.operation, value: selection.identities[0], name: selection.names[0]!, record: selection.records[0] });
    await this.tokens.written();
    return token;
  }

  private selectedName(record: unknown, source: IdentitySource): string {
    const report = record !== null && typeof record === "object" ? this.run.unlisted.get(record) : undefined;
    if (report === undefined || report.name !== undefined) return report?.name ?? recordName(record, source);
    return interleave(texts.unlisted_name, [String(report.id)]);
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
      this.run.notes.push(interleave(texts.outside_list_note, [id, source[KEYS.collection], source[KEYS.operation], probe.operation, statusText(attempt.read), tried.length ? interleave(texts.tried_first, [tried.map((entry) => probeText(entry)).join(texts.list_separator)]) : ""]));
      return { record, report };
    }
    throw this.matchQuestion(step, source, read, [], { id }, item, tried);
  }

  private splittable(input: PlanInput): boolean {
    const goals = this.goals();
    return this.plan.set === undefined && goals.length === 1 && goals[0]!.key === input.step;
  }

  private checkElements(input: PlanInput, many: ManyInput, selected: readonly unknown[], split: boolean): void {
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
    const operation = planStep(this.run, input.step)?.operation;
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

  private listKey(source: IdentitySource): readonly string[] | null | undefined {
    const loaded = this.deps.corpus.valueSource(source[KEYS.operation]);
    return isLoaded(loaded) ? (loaded.document[KEYS.lists] ?? []).find((list) => list[KEYS.records] === source[KEYS.records])?.[KEYS.key] : undefined;
  }

  private copiedMembers(step: PlanStep): readonly string[] {
    const fromStep = (ref: string, depth = 0): boolean => {
      if (depth > 8) return false;
      const binding = this.input(ref)?.binding;
      if (binding?.kind === bindings.same_as && binding.ref !== ref) return fromStep(binding.ref, depth + 1);
      return binding?.kind === bindings.set || binding?.kind === bindings.select ? binding.step === step.key : ref === step.serves;
    };
    return this.plan.inputs.flatMap((input) => {
      const binding = input.binding;
      if (binding?.kind === bindings.same_record && fromStep(binding.anchor)) return [binding.record_member];
      if (binding?.kind === bindings.from_record && fromStep(binding.set)) return [binding.member];
      return [];
    });
  }

  private sameRecordKey(record: unknown, source: IdentitySource, stated: readonly string[] | null | undefined, copied: readonly string[]): string | undefined {
    const present = (value: unknown): boolean => value !== undefined && value !== null && String(value).length > 0;
    if (stated === undefined) {
      const value = memberValue(record, source[KEYS.records], source[KEYS.identity]);
      return present(value) ? normalized(String(value)) : undefined;
    }
    if (stated === null) {
      const value = memberValue(record, source[KEYS.records], source[KEYS.identity]);
      return present(value) ? canonicalJson([value, ...copied.map((member) => memberValue(record, source[KEYS.records], member) ?? null)] as JsonValue) : undefined;
    }
    const values = stated.map((member) => memberValue(record, source[KEYS.records], member));
    return values.every(present) ? canonicalJson(values.map((value) => normalized(String(value)))) : undefined;
  }

  private unique(read: ListRead, source: IdentitySource, step: PlanStep): ListRead {
    const stated = this.listKey(source);
    const copied = stated === null ? this.copiedMembers(step) : [];
    const unkeyed = stated === null;
    const seen = new Set<string>();
    const kept: unknown[] = [];
    for (const record of read.records) {
      const key = this.sameRecordKey(record, source, stated, copied);
      if (key !== undefined && seen.has(key)) continue;
      if (key !== undefined) seen.add(key);
      kept.push(record);
    }
    const dropped = read.records.length - kept.length;
    if (dropped === 0) return read;
    this.run.notes.push(interleave(unkeyed ? texts.identical_dropped : texts.duplicates_dropped, [source[KEYS.collection], String(dropped)]));
    return { ...read, records: kept, duplicates: dropped };
  }

  private matchQuestion(step: PlanStep, source: IdentitySource, read: ListRead, candidates: readonly unknown[], spec: { readonly match?: Readonly<Record<string, JsonValue>>; readonly id?: string }, item?: RunItem, unconfirmed?: readonly ProbeRead[], previousQuestion?: Question, full = false): RunStop {
    if (!read.complete && !read.first_page_only && unconfirmed === undefined) return this.incomplete(listLabel(source), read);
    const everything = candidates.length === 0 && read.complete;
    const eligible = everything ? lookupCandidates(read.records, source, {}, new Map(), this.constraints(step, source, item)) : candidates;
    const offered = eligible.filter((record) => {
      const id = memberValue(record, source[KEYS.records], source[KEYS.identity]);
      return id !== undefined && id !== null;
    });
    const nameMember = source[KEYS.name];
    const named = nameMember === null ? undefined : spec.match?.[nameMember];
    const names = everything && typeof named === "string" ? offered.map((record) => recordName(record, source)) : [];
    const likely = everything && typeof named === "string" ? likelyValues([named], names) : [];
    const suggestion = likely.length === 1 ? String(likely[0]) : undefined;
    if (suggestion !== undefined) {
      const index = names.indexOf(suggestion);
      offered.unshift(...offered.splice(index, 1));
    }
    const previous = new Map<JsonValue, string>();
    const preview = previousQuestion?.facts?.candidates;
    if (Array.isArray(preview)) {
      for (const choice of preview) if (isObject(choice) && typeof choice.token === "string" && choice.id != null) previous.set(choice.id, choice.token);
    }
    const visible = full ? offered : offered.slice(0, limits.candidate_preview_size);
    const shown = visible.map((record) => {
      const name = recordName(record, source);
      const id = memberValue(record, source[KEYS.records], source[KEYS.identity]) as JsonValue;
      const token = previous.get(id) ?? this.tokens.register({ kind: tokenKinds.record, operation: step.operation, value: id, record, name });
      return { record, name, id, token };
    });
    if (shown.length) this.tokens.save();
    const used = Object.keys(spec.match ?? {});
    const unreturned = candidates.length === 0 ? this.unreturned(read, source[KEYS.records], used) : [];
    const consumer = step.serves === undefined ? undefined : this.input(step.serves);
    const needing = consumer === undefined ? undefined : planStep(this.run, consumer.step);
    const reason = unconfirmed !== undefined ? stops.id_not_confirmed : candidates.length === 0 ? stops.no_match : stops.several_matches;
    let question = matchQuestion({ step, source, read, shown, spec, unconfirmed, suggestion, everything, candidateCount: candidates.length, offeredCount: offered.length, unreturned, needing,
      hasReader: !this.run.sent && candidates.length === 0 && unconfirmed === undefined && spec.id === undefined && this.deps.corpus.readers(source).length > 0 });
    if (step.repeat !== undefined && item !== undefined && this.run.items?.includes(item)) question = {
      ...question, facts: { ...question.facts, request_item: item.index, selection_scope: choiceScope(this.run, item, step), item: item.name,
        selection_spec: { ...(spec.match === undefined ? {} : { match: { ...spec.match } }), ...(spec.id === undefined ? {} : { id: spec.id }) } },
    };
    return new RunStop(reason, question.ask, offered.length > limits.candidate_preview_size ? { ...question, lookup: { step: step.key, ...(spec.match === undefined ? {} : { match: spec.match }), ...(spec.id === undefined ? {} : { id: spec.id }) } } : question);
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

  private async matching(step: PlanStep, source: IdentitySource, read: ListRead, given?: readonly SetCondition[], scope?: number, context?: NestedContext): Promise<Matching> {
    const setInput = this.input(step.key);
    const stated: readonly SetCondition[] = given ?? (setInput?.binding?.kind === bindings.set ? setInput.binding.where : []);
    const leaves = conditionLeaves(stated);
    const where = leaves.filter((condition) => condition.compare !== compareModes.child_list);
    const keyOf = (condition: SetCondition): string => canonicalJson([step.key, scope ?? null, condition.ref]);
    if (!read.complete) throw this.incomplete(source[KEYS.collection], read);
    const resolved = new Map(context?.conditionValues);
    for (const condition of where.flatMap((entry) => [entry, ...entry.alternatives?.of ?? []])) {
      if (condition.token !== undefined && condition.resource_step !== undefined) {
        const picked = this.tokens.token(condition.token, condition.ref, condition.resource_operation ?? "");
        resolved.set(condition.resource_step, picked.value);
        if (!this.run.selections.has(condition.resource_step)) this.run.selections.set(condition.resource_step, chosen(picked));
        continue;
      }
      if (condition.resource_step === undefined) continue;
      const selection = this.run.selections.get(condition.resource_step);
      if (selection !== undefined && !resolved.has(condition.resource_step)) resolved.set(condition.resource_step, selection.identities[0]!);
    }
    const unavailable = (record: unknown): ReadonlySet<string> => {
      const origin = recordOrigin(this.run, record);
      return new Set(origin === undefined ? [] : leaves.filter((condition) => condition.child === undefined && conditionMembers(condition).some((member) => !origin.members.has(member))).map((condition) => condition.member));
    };
    const unsupplied = (record: unknown): boolean => unavailable(record).size > 0;
    const grouped = stated.some((condition) => condition.branches !== undefined);
    const undecided = grouped ? [] : read.records.filter(unsupplied).map((record) => recordName(record, source));
    const pending = where.filter((entry) => entry.resource_step !== undefined && !resolved.has(entry.resource_step));
    let records = read.records.filter((record) => grouped || !unsupplied(record));
    const perRecord = new Map<unknown, Map<string, JsonValue | undefined>>();
    if (pending.length) {
      for (const condition of pending) {
        const eligible = records.filter((record) => selectionTruth(record, source[KEYS.records], stated, resolved, new Map(), new Set([...unavailable(record), ...pending.map((entry) => entry.member)])) !== false);
        const targets = await this.perRecordTargets(source, eligible, condition, keyOf(condition), context);
        if (targets === undefined) continue;
        for (const [record, target] of targets) perRecord.set(record, new Map([...(perRecord.get(record) ?? resolved), [condition.resource_step!, target]]));
      }
    }
    const children = new Map<string, ReadonlyMap<unknown, boolean | undefined>>();
    for (const condition of leaves) if (condition.child !== undefined) {
      const outcome = await this.childMatches(source, records.filter((record) => selectionTruth(record, source[KEYS.records], stated, perRecord.get(record) ?? resolved, new Map(), unavailable(record)) !== false), condition, keyOf(condition), context);
      const kept = new Set(outcome.kept);
      const uncertain = new Set(outcome.undecided);
      children.set(condition.ref, new Map(read.records.map((record) => [record, uncertain.has(record) ? undefined : kept.has(record)])));
    }
    const truths = new Map(records.map((record) => [record, selectionTruth(record, source[KEYS.records], stated, perRecord.get(record) ?? resolved, children, unavailable(record))]));
    const unresolved = [...truths].filter(([, truth]) => truth === undefined).map(([record]) => recordName(record, source));
    undecided.push(...unresolved);
    records = records.filter((record) => truths.get(record) === true);
    if (unresolved.length && this.goals().some((goal) => goal.effect === effects.write)) throw new RunStop(stops.child_list_unreadable, interleave(texts.undecided, [String(undecided.length)]), undefined, undefined, { undecided });
    this.unreadable(read.records, source[KEYS.records], stated);
    for (const condition of leaves) {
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
    return { records, where: stated, undecided, ...(excluded.length ? { excluded } : {}) };
  }

  private selection(step: PlanStep, source: IdentitySource, read: ListRead, found: Matching, callerScoped: boolean): Selection {
    const { records, where, undecided, excluded, unverified } = found;
    const selectedBy = where.map((condition) => condition.member);
    this.unreadableStop(source[KEYS.collection]);
    const unreadable = this.run.unreadable.filter((entry) => entry.count > 0);
    const gone = this.run.gone;
    this.unmatchedValues(source, read, where);
    if (records.length === 0) {
      this.run.selections.set(step.key, { records, identities: [], names: [], read, ...(unverified?.length ? { unverified } : {}), ...(undecided.length ? { undecided } : {}) });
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
      const lacking = this.unreturned(read, source[KEYS.records], conditionLeaves(where).filter((condition) => condition.compare !== compareModes.child_list && !absentOnly(condition)).flatMap(conditionMembers));
      if (lacking.length) throw this.notReturned(source[KEYS.collection], source[KEYS.records], lacking, read.records.length, (callerScoped ? texts.caller_scope : "") + kinSummary(read) + left);
      const none = (unverified?.length ? texts.no_verified_matches : interleave(texts.empty_set, [source[KEYS.collection]])) + (callerScoped ? texts.caller_scope : "") + kinSummary(read) + (undecided.length ? interleave(texts.undecided, [String(undecided.length)]) : "") + left + seen;
      const scope = this.plan.sets?.find((set) => set.ref === step.key || set.outer === step.key || set.ancestors?.includes(step.key));
      const independent = (this.plan.sets?.length ?? 0) > 1 && read.complete && kinComplete(read) && !unverified?.length && undecided.length === 0;
      if (!independent && this.goals().some((goal) => goal.effect === effects.write && (!scope || goal.repeat === scope.ref))) throw new RunStop(stops.empty_set, none, undefined, undefined, unverified?.length ? { unverified: [...unverified] } : undefined);
      this.run.notes.push(none);
      return { records, identities: [], names: [], read, ...(unverified?.length ? { unverified } : {}), ...(undecided.length ? { undecided } : {}) };
    }
    return {
      records, identities: records.map((record) => identityOf(source, (member) => this.bound(record, source[KEYS.records], member, step.key)) as JsonValue),
      names: records.map((record) => recordName(record, source, selectedBy)), read, ...(unverified?.length ? { unverified } : {}), ...(excluded === undefined ? {} : { excluded }), ...(undecided.length ? { undecided } : {}),
      ...(unreadable.length ? { unreadable } : {}), ...(gone.length ? { gone: [...gone] } : {}),
    };
  }

  private unmatchedValues(source: IdentitySource, read: ListRead, where: readonly SetCondition[]): void {
    for (const condition of conditionLeaves(where)) {
      const stated = (condition.alternatives?.of ?? []).filter((alternative) => (alternative.value !== undefined || fragmentSays(alternative) !== undefined) && alternative.compare !== compareModes.fixed_values);
      const missing = stated.filter((alternative) => !read.records.some((record) => carried(record, source[KEYS.records], condition.coalesce === undefined ? alternative : { ...alternative, coalesce: condition.coalesce })));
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
    const step = planStep(this.run, sourceRef(this.run, inner));
    const source = step?.source;
    const outerSource = planStep(this.run, sourceRef(this.run, outer))?.source;
    const selected = this.run.selections.get(outer);
    if (step === undefined || source === undefined || outerSource === undefined || selected === undefined) return undefined;
    const existing = this.run.selections.get(inner)?.owners;
    if (existing) return existing;
    const progress: NestedSelectionProgress = this.run.nestedSelection ??= {
      cursor: 0, unverified: [...selected.unverified ?? []], owners: [], reads: [], readFor: [], found: { records: [], where: [], undecided: [], excluded: [] },
    };
    const { owners, reads, readFor, found } = progress;
    for (; progress.cursor < selected.records.length; progress.cursor += 1) {
      this.workBudget();
      const index = progress.cursor;
      const record = selected.records[index];
      const parent = selected.owners?.[index];
      const name = selected.names[index] ?? "";
      const owner: OuterRecord = { ref: outer, record, identity: selected.identities[index]!, name: parent ? interleave(texts.nested_item, [name, parent.name]) : name, ...(parent ? { outer: parent } : {}) };
      const context: NestedContext = { index, name: owner.name, setRef: inner, outer: owner, steps: new Map(), conditionValues: new Map(), unverified: progress.unverified };
      const missed = this.waited(step).some((key) => {
        const producer = resultItem(this.run, context, key);
        return producer !== undefined && (producer.withheld !== undefined || this.failedRecord(producer));
      });
      if (missed || !await this.resolveNestedConditions(inner, context)) continue;
      let read: ListRead;
      try { read = await this.lookup(step, source, context); }
      catch (error) {
        if (this.parentGone(error, owner.record, owner.name, owner.identity, source[KEYS.collection])) continue;
        if (error instanceof RunStop && error.outcome !== undefined && !pausing.includes(error.reason)) throw new RunStop(error.reason, interleave(texts.nested_read_stopped, [source[KEYS.collection], outerSource[KEYS.collection], owner.name]) + error.detail, undefined, error.outcome, error.facts);
        throw error;
      }
      const matched = await this.matching(step, source, read, undefined, index, context);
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
      const key = canonicalJson([entry.member, entry.values, entry.taken, entry.reason]);
      const group = excluded.get(key) ?? { ...entry, names: [] };
      for (const name of entry.names) group.names.push(name);
      excluded.set(key, group);
    }
    const { excluded: _excluded, ...matched } = found;
    this.run.selections.set(inner, { owners, ...this.selection(step, source, all, { ...matched, unverified: progress.unverified, ...(excluded.size ? { excluded: [...excluded.values()] } : {}) }, source[KEYS.scope] === listScopes.caller || outerSource[KEYS.scope] === listScopes.caller) });
    delete this.run.nestedSelection;
    return owners;
  }

  private async resolveNestedConditions(inner: string, context: NestedContext): Promise<boolean> {
    const binding = (this.input(inner) ?? this.input(sourceRef(this.run, inner)))?.binding;
    if (binding?.kind !== bindings.set) return true;
    for (const group of conditionLeaves(binding.where)) {
      for (const condition of group.alternatives?.of ?? [group]) {
        if (condition.resource_step === undefined || condition.token !== undefined) continue;
        const step = planStep(this.run, condition.resource_step);
        const resource = step?.source;
        if (step === undefined || resource === undefined) throw new RunStop(stops.child_list_unreadable, condition.ref);
        if (this.plan.inputs.some((input) => input.step === step.key && input.binding?.kind === bindings.record_member)) continue;
        let matches: readonly unknown[];
        try {
          const read = await this.lookup(step, resource, context);
          if (!read.complete) throw this.incomplete(resource[KEYS.collection], read);
          matches = lookupCandidates(read.records, resource, step.condition_match ?? {}, await this.narrowing(resource), this.constraints(step, resource, context));
        } catch (error) {
          if (this.deniedLookup(error, step.operation, context)) return false;
          throw error;
        }
        if (matches.length > 1) throw new RunStop(stops.record_condition_ambiguous, interleave(texts.record_condition_ambiguous, [context.name, resource[KEYS.collection], matches.map((record) => recordName(record, resource)).join(texts.list_separator)]));
        context.conditionValues.set(step.key, matches.length ? this.bound(matches[0], resource[KEYS.records], resource[KEYS.identity], step.key) as JsonValue : undefined);
      }
    }
    return true;
  }

  private deniedLookup(error: unknown, operation: string, context?: NestedContext, record?: { name: string; id: JsonValue }): boolean {
    if (!context || !(error instanceof RunStop) || pausing.includes(error.reason)) return false;
    const status = error.outcome?.http_status ?? error.facts?.http_status;
    if (status !== codes.access_denied_status) return false;
    const owner = { name: context.outer.name, id: context.outer.identity };
    context.unverified.push({ owner, ...(record ? { record } : {}), operation, http_status: status });
    return true;
  }

  private goneBefore(record: unknown, id: JsonValue, list: string): boolean {
    if (id !== null && id !== undefined) return this.run.gone.some((entry) => entry.list === list && canonicalJson(entry.id) === canonicalJson(id));
    return record !== null && typeof record === "object" && (this.run.goneParents.get(record)?.has(list) ?? false);
  }

  private parentGone(error: unknown, record: unknown, name: string, id: JsonValue, list: string): boolean {
    const outcome = error instanceof RunStop ? error.outcome : undefined;
    if (outcome === undefined || outcome.status !== invoked.failed || !limits.parent_gone.http_statuses.includes(outcome.http_status ?? 0)) return false;
    const code = outcome.error?.[errorMembers.error_code] ?? outcome.error?.[errorMembers.code];
    if (this.goneBefore(record, id, list)) return true;
    if (record !== null && typeof record === "object") this.run.goneParents.set(record, (this.run.goneParents.get(record) ?? new Set<string>()).add(list));
    this.run.gone.push({ name, id, list, ...(outcome.http_status === undefined ? {} : { http_status: outcome.http_status }), ...(typeof code === "string" ? { error_code: code } : {}) });
    this.run.notes.push(interleave(texts.parent_gone_note, [name, list, String(outcome.http_status)]));
    return true;
  }

  private unreadable(records: readonly unknown[], address: string, where: readonly SetCondition[]): void {
    const checked = new Set<string>();
    for (const condition of conditionLeaves(where)) {
      if (condition.compare !== compareModes.date && condition.compare !== compareModes.number || condition.tests?.some((test) => test.operator === "present")) continue;
      for (const path of conditionMembers(condition)) {
        const key = canonicalJson([condition.compare, path]);
        if (checked.has(key)) continue;
        checked.add(key);
        const eligible = condition.coalesce === undefined ? records : records.filter((record) => suppliedMember(record, address, condition) === path);
        const present = eligible.flatMap((record) => memberValues(record, address, path)).filter((value) => value !== undefined && value !== null);
        const bad = present.filter((value) => !readable(condition.compare, value));
        const member = shortMember(address, path);
        const known = this.run.unreadable.findIndex((entry) => entry.member === member && entry.compare === condition.compare);
        const before = known < 0 ? undefined : this.run.unreadable[known];
        const entry = { member, compare: condition.compare, count: bad.length + (before?.count ?? 0), present: present.length + (before?.present ?? 0), example: (before?.example ?? bad[0] ?? null) as JsonValue };
        if (known < 0) this.run.unreadable.push(entry); else this.run.unreadable[known] = entry;
      }
    }
  }

  private unreadableStop(collection: string): void {
    const all = this.run.unreadable.find((entry) => entry.count > 0 && entry.count === entry.present);
    if (all !== undefined) throw new RunStop(stops.values_unreadable, interleave(texts.values_unreadable, [all.member, collection, texts.compared_as[all.compare as "date" | "number"], String(all.count), JSON.stringify(all.example)]), undefined, undefined, { member: all.member, compare: all.compare, records: all.count, example: all.example });
  }

  private async recordValues(step: PlanStep, source: IdentitySource, record: unknown, item?: RunItem): Promise<{ readonly entries: MemberValue[]; readonly values: Record<string, unknown> }> {
    const entries: MemberValue[] = [];
    for (const input of this.plan.inputs) {
      if (input.step !== step.key) continue;
      const value = input.binding?.kind === bindings.record_member ? this.bound(record, source[KEYS.records], input.binding.member, input.ref) : this.resolveBinding(input, input.binding, item);
      if (value !== undefined) entries.push({ member: input.member, value });
    }
    return { entries, values: assemble(entries, await this.slots(step.operation)) };
  }

  private async childMatches(source: IdentitySource, records: readonly unknown[], condition: SetCondition, key: string, context?: NestedContext): Promise<{ kept: unknown[]; undecided: unknown[] }> {
    const child = condition.child;
    const step = child === undefined ? undefined : planStep(this.run, child.step);
    const list = step?.list;
    if (child === undefined || step === undefined || list === undefined || list[KEYS.records] !== child.records) throw new RunStop(stops.child_list_unreadable, interleave(texts.child_list_unreadable, [condition.ref]));
    const collection = this.deps.corpus.operation(step.operation)?.path ?? step.operation;
    const saved = this.tracksRecordSelection() ? this.run.childMatches ??= new Map() : undefined;
    const progress: ChildMatchProgress = saved?.get(key) ?? { cursor: 0, kept: [], undecided: [], seen: [], parents: [] };
    saved?.set(key, progress);
    const { kept, seen, parents } = progress;
    if (progress.reported === true) return { kept, undecided: progress.undecided };
    for (; progress.cursor < records.length; progress.cursor += 1) {
      this.workBudget();
      const record = records[progress.cursor];
      const { entries, values } = await this.recordValues(step, source, record, context);
      let read: ListRead;
      try { read = await this.readList(step.operation, list[KEYS.records], list[KEYS.paging], values, entries); }
      catch (error) {
        const name = recordName(record, source);
        const id = recordIdentity(record, source) ?? null;
        if (this.parentGone(error, record, name, id, collection) || child.count === undefined && child.latest === undefined && this.deniedLookup(error, step.operation, context, { name, id })) continue;
        if (error instanceof RunStop && error.outcome !== undefined && !pausing.includes(error.reason)) {
          throw new RunStop(error.reason, interleave(texts.child_read_stopped, [collection, source[KEYS.collection], name, String(id), error.detail]), undefined, error.outcome, { ...error.facts, list: collection, parent: { name, id } });
        }
        throw error;
      }
      const parent = { name: context ? interleave(texts.nested_item, [recordName(record, source), context.name]) : recordName(record, source), id: recordIdentity(record, source) ?? null };
      for (const result of read.records) {
        seen.push(result);
        parents.push(parent);
      }
      this.unmatchedValues({ ...source, records: child.records, collection }, read, child.where);
      const evaluated = evaluateChildren(condition, read.records, read.complete);
      this.unreadable(child.latest === undefined ? read.records : evaluated.meeting, list[KEYS.records], child.where);
      const meeting = evaluated.meeting;
      if (record !== null && typeof record === "object") {
        const members = [...new Set([...list[KEYS.show], ...evidenceMembers(child.where), ...(child.distinct_by === undefined ? [] : [child.distinct_by]), ...(child.latest === undefined ? [] : [child.latest.member])])];
        this.run.matched.set(record, [...(this.run.matched.get(record) ?? []).filter((entry) => entry.condition_ref !== condition.ref), { condition_ref: condition.ref, list: step.name, count: evaluated.matching, records: meeting.slice(0, limits.max_matched_shown).map((candidate) => {
          const fallback = fallbackEvidence(candidate, list[KEYS.records], child.where);
          return { ...recordShow(candidate, list[KEYS.records], members), ...(fallback.length ? { coalesce: fallback } : {}) } as JsonObject;
        }),
          ...(evaluated.minimum === undefined ? {} : { says: interleave(evaluated.minimum === evaluated.maximum ? texts.condition_says.exact_count : texts.condition_says.lower_bound, [String(evaluated.minimum)]), lower_bound: evaluated.minimum, upper_bound: Number.isFinite(evaluated.maximum) ? evaluated.maximum! : null }),
          ...(child.distinct_by === undefined ? {} : { distinct_count: evaluated.minimum!, missing_values: evaluated.missing! }),
          ...(child.latest === undefined ? {} : { ordering: child.latest as unknown as JsonObject }),
          outcome: evaluated.truth === undefined ? "undetermined" : evaluated.truth ? "match" : "no_match",
        }]);
      }
      if (evaluated.truth === undefined && child.count === undefined && child.latest === undefined) throw this.incomplete(collection, read);
      if (evaluated.truth === undefined) progress.undecided.push(record);
      if (evaluated.truth === true) kept.push(record);
    }
    const lacking = this.unreturned({ records: seen, complete: true, first_page_only: false, pages: 0 }, list[KEYS.records], conditionLeaves(child.where).filter((entry) => !absentOnly(entry)).flatMap(conditionMembers));
    const before = this.run.childReads.get(step.key);
    this.run.childReads.set(step.key, { step: step.key, reads: records.length + (before?.reads ?? 0), records_read: seen.length + (before?.records_read ?? 0), parents_read: records.length + (before?.parents_read ?? 0), parents_matched: kept.length + (before?.parents_matched ?? 0), records: [...before?.records ?? [], ...seen], parents: [...before?.parents ?? [], ...parents] });
    if (lacking.length) throw this.notReturned(collection, list[KEYS.records], lacking, seen.length);
    progress.reported = true;
    return { kept, undecided: progress.undecided };
  }

  private async perRecordTargets(source: IdentitySource, records: readonly unknown[], condition: SetCondition, key: string, context?: NestedContext): Promise<Map<unknown, JsonValue> | undefined> {
    const step = planStep(this.run, condition.resource_step!);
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
      const { entries, values } = await this.recordValues(step, source, record, context);
      let read: ListRead;
      try {
        read = this.unique(await this.readList(step.operation, resource[KEYS.records], resource[KEYS.paging], values, entries), resource, step);
        if (context && !read.complete) throw this.incomplete(resource[KEYS.collection], read);
      } catch (error) {
        if (this.deniedLookup(error, step.operation, context, { name: recordName(record, source), id: recordIdentity(record, source) as JsonValue })) continue;
        throw error;
      }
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
    const source = planStep(this.run, sourceRef(this.run, fills))?.source;
    const scalars = this.plan.inputs.filter((input) => input.binding?.kind === bindings.from_record && sourceRef(this.run, input.binding.set) === sourceRef(this.run, fills)
      && this.goals().some((goal) => goal.key === input.step && sourceRef(this.run, goal.repeat ?? this.plan.set?.ref ?? "") === sourceRef(this.run, fills))
      && !input.member.includes(addresses.array_marker) && this.memberDocument(input)?.[KEYS.many] === undefined);
    const groups = new Map<string, { readonly owner: OuterRecord | undefined; readonly indices: number[] }>();
    for (const [index] of selection.records.entries()) {
      const owner = selection.owners?.[index];
      const scope = [];
      for (let parent = owner; parent; parent = parent.outer) scope.push([parent.ref, parent.identity]);
      const values = scalars.map((input) => {
        const binding = input.binding;
        const value = binding?.kind === bindings.from_record && source !== undefined ? this.bound(selection.records[index], source[KEYS.records], binding.member, input.ref) : undefined;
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
          index: items.length, name: owner === undefined ? name : interleave(texts.nested_item, [name, owner.name]),
          ...(owner === undefined ? {} : { outer: owner }),
          batch: { records: chosen.map((index) => selection.records[index]), identities: chosen.map((index) => selection.identities[index]!), names, indices: chosen.map((index) => indices?.[index] ?? index) },
          batch_for: fills, steps: new Map(),
        });
      }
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
    if (this.plan.sets !== undefined || set?.outer !== undefined || this.orderedScopes()) return undefined;
    const binding = set === undefined ? undefined : this.input(set.ref)?.binding;
    return binding?.kind === bindings.set ? binding.files : undefined;
  }

  private workBudget(): void {
    if (this.signal.aborted) throw this.interrupted();
  }

  private async walkFiles(named: FileSet): Promise<void> {
    const files = fileStage(this.run, this.deps.invoker, named);
    if (files.phase === phases.inventory) await inventoryFiles(this.run, files, named, this.goals(), () => this.workBudget());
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
        if (files.phase === phases.review && files.reviewed.length) { this.review.confirmReviewed(files); return; }
        if (files.phase === phases.send) this.assertStageConsumed(files, once, goals, true);
        if (stalled || goals.some((goal) => runsOnce(this.run, goal.key) && !this.settled(this.held(once, goal.key)))) {
          if (files.phase === phases.send) { clearFileStage(files); throw new RunStop(limits.paused_reason, texts.budget_pause); }
          this.finishWalk(goals, items, true);
          return;
        }
        clearFileStage(files);
        files.onceDone = true;
      }
      while (files.cursor < items.length) {
        if (files.batchEnd <= files.cursor) files.batchEnd = batchEnd(items, files.cursor, goals.filter((goal) => !runsOnce(this.run, goal.key)).length);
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
        if (files.reviewed.length) { this.review.confirmReviewed(files); return; }
        this.finishWalk(goals, items, true);
        return;
      }
      if (files.approved.size) throw new RunStop(stops.compose_refused, executionConfig.files.messages.changed);
      if (items.every((item) => goals.every((goal) => !appliesToItem(goal, item) || this.settled(this.held(item, goal.key))) || this.failedRecord(item))) {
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

  private async walkRecords(items: readonly RunItem[]): Promise<void> {
    if (this.orderedScopes()) return this.walkOrderedRecords(items);
    const stage = this.run.recordRun ??= this.review.recordStage(items);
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
              if (!onceStage && (this.failedRecord(item) || goals.every((goal) => !appliesToItem(goal, item) || this.settled(this.held(item, goal.key))))) {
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
        if (stage.phase === phases.review && stage.reviewed.length) { this.review.confirmReviewed(stage); return; }
        if (onceStage) {
          const complete = goals.every((goal) => !runsOnce(this.run, goal.key) || this.settled(this.held(once, goal.key)));
          if (complete || stage.phase === phases.send) {
            clearStage(stage);
            stage.onceDone = complete;
            continue;
          }
        } else if (stage.phase === phases.send && items.some((item) => item.withheld === undefined && !this.failedRecord(item) && goals.some((goal) => appliesToItem(goal, item) && !this.settled(this.held(item, goal.key))))) {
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

  private orderedScopes(): boolean {
    const goals = this.goals();
    const first = goals.findIndex((goal) => !runsOnce(this.run, goal.key));
    return this.plan.sets !== undefined || this.plan.set?.fills === true && goals.length > 1 || goals.some((goal, index) => index > first && runsOnce(this.run, goal.key));
  }

  private async walkOrderedRecords(items: readonly RunItem[]): Promise<void> {
    let stage = this.run.recordRun ??= this.review.recordStage(items);
    const goals = this.goals();
    const once = this.plan.set?.once?.length ? this.run.once ??= { index: 0, name: "", steps: new Map() } : undefined;
    this.run.status = statuses.paused;
    this.nextWriteAt = stage.nextWriteAt;
    try {
      for (;;) {
        let stalled = false;
        for (const goal of goals) {
          const scope = this.stagedScopes() ? this.scopes().find((candidate) => candidate.ref === goal.repeat) : undefined;
          if (scope && !this.run.loadedScopes?.has(scope.ref)) {
            if (stage.phase === phases.review && stage.reviewed.length) break;
            if (!this.scopeReady(scope)) throw new RunStop(stops.handed_value_missing, texts.not_sent, undefined, undefined, { selection: scope.ref, after: [...scope.after ?? []] });
            await this.loadScope(scope);
            stage = this.run.recordRun = this.review.recordStage(items);
          }
          if (goal.effect === effects.read && stage.phase === phases.review && stage.reviewed.length) break;
          const due = runsOnce(this.run, goal.key) ? once === undefined ? [] : [once] : items.filter((item) => appliesToItem(goal, item));
          for (const item of due) {
            this.workBudget();
            const waiting = await this.walkRange(goals, [item], once, stage, goal);
            if (waiting === undefined) return;
            stalled ||= waiting;
            if (stage.phase === phases.send) this.assertStageConsumed(stage, item, [goal], item === once);
            if (item !== once) stage.changedItems.add(item);
          }
          this.ownSelections([goal], due);
          if (stalled) break;
        }
        if (stage.phase === phases.review && stage.reviewed.length) { this.review.confirmReviewed(stage); return; }
        const remaining = goals.some((goal) => runsOnce(this.run, goal.key)
          ? !this.settled(this.held(once, goal.key))
          : items.some((item) => appliesToItem(goal, item) && item.withheld === undefined && !this.failedRecord(item) && !this.settled(this.held(item, goal.key))));
        if (stage.phase === phases.send && remaining) { clearStage(stage); continue; }
        this.finishWalk(goals, items, stalled);
        stage.approved.clear();
        return;
      }
    } finally {
      stage.nextWriteAt = this.nextWriteAt;
      this.clearStoppedStage(stage);
    }
  }

  private clearStoppedStage(stage: RecordRun): void {
    if (this.run.status === statuses.failed || this.run.status === statuses.stopped) clearStage(stage);
  }

  private clearStoppedFileStage(files: FileRun): void {
    if (this.run.status === statuses.failed || this.run.status === statuses.stopped) clearFileStage(files);
  }

  private assertStageConsumed(files: ReviewedStage, item: RunItem, goals: readonly PlanStep[], once: boolean): void {
    for (const goal of goals) {
      if (runsOnce(this.run, goal.key) === once && files.approved.has(goal.key + refSeparator + String(item.index))) throw this.review.changedReview(goal.key, item);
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

  private scopes(): readonly PlanSet[] {
    return this.plan.sets ?? (this.plan.set ? [this.plan.set] : []);
  }

  private stagedScopes(): boolean {
    return this.scopes().some((scope) => scope.after?.length);
  }

  private scopeReady(scope: PlanSet): boolean {
    return (scope.after ?? []).every((key) => {
      if (runsOnce(this.run, key)) return this.held(this.run.once, key)?.outcome === invoked.completed;
      const step = planStep(this.run, key);
      return step?.repeat !== undefined && this.run.loadedScopes?.has(step.repeat) &&
        this.run.items!.filter((item) => appliesToItem(step, item)).every((item) => item.withheld !== undefined || this.failedRecord(item) || this.held(item, key)?.outcome === invoked.completed);
    });
  }

  private async loadScope(scope: PlanSet): Promise<void> {
    const loaded = this.run.loadedScopes ??= new Set();
    if (loaded.has(scope.ref)) return;
    const parents = scope.ancestors ?? (scope.outer ? [scope.outer] : []);
    const sources = [scope.ref, ...(scope.collections ?? []), ...parents].map((key) => sourceRef(this.run, key));
    await this.resolve(readPrerequisites(this.plan.steps, sources));
    const members = await this.buildItems(scope);
    const items = this.run.items!;
    for (const item of members) items.push({ ...item, index: items.length, setRef: scope.ref });
    loaded.add(scope.ref);
  }

  private async buildItems(only?: PlanSet): Promise<RunItem[]> {
    const set = this.plan.set;
    if (set === undefined) return this.namedItems();
    const items: RunItem[] = [];
    if (!only) this.run.withheld = [];
    for (const input of this.plan.inputs) {
      if (input.binding?.kind !== bindings.set || input.binding.files === undefined) continue;
      const found = await inventoryFileSelection(this.deps.invoker, input.binding.files, this.goals().filter((goal) => goal.repeat === input.ref), () => this.workBudget());
      this.run.selections.set(input.ref, found.selection);
      this.fileItems.set(input.ref, found.items);
    }
    for (const scope of only ? [only] : this.scopes()) {
      const chain = [...(scope.ancestors ?? (scope.outer ? [scope.outer] : [])), scope.ref];
      for (const ref of chain) {
        const original = sourceRef(this.run, ref);
        const source = original === ref ? undefined : original;
        if (source !== undefined && !this.run.selections.has(ref)) {
          const selection = this.run.selections.get(source);
          if (selection !== undefined) this.run.selections.set(ref, selection);
        }
      }
      for (let i = 1; i < chain.length; i++) {
        const inner = chain[i]!;
        const outer = chain[i - 1]!;
        const relation = scope.relations?.find((entry) => entry.child === inner && entry.parent === outer);
        if (relation !== undefined) await this.relatedSelection(relation);
        else if (!(inner === scope.ref && scope.source_ref !== undefined)) await this.nestedSelection(inner, outer);
      }
      for (const ref of scope.collections ?? []) {
        if (ref === scope.ref) continue;
        const source = sourceRef(this.run, ref);
        if (source !== ref && !this.run.selections.has(ref)) {
          const selection = this.run.selections.get(source);
          if (selection !== undefined) this.run.selections.set(ref, selection);
        }
        if (scope.outer !== undefined) await this.nestedSelection(ref, scope.outer);
      }
      const members = scope.collections === undefined ? this.itemsForSet(scope) : jointCollectionItems(scope.collections, this.run.selections, (ref, item) => {
        const input = this.input(ref) ?? this.input(sourceRef(this.run, ref));
        const many = input === undefined ? undefined : this.memberDocument(input)?.[KEYS.many];
        const maximum = many?.[KEYS.max_items];
        return maximum === undefined ? undefined : maximum - this.sharedCount(input!.step, many!, item);
      });
      for (const item of members) items.push(this.plan.sets ? { ...item, setRef: scope.ref, index: items.length } : item);
    }
    if (!only && items.length === 0 && !this.run.withheld.length && !this.plan.set?.once?.length && this.goals().some((goal) => goal.effect === effects.write)) throw new RunStop(stops.empty_set, this.run.notes.at(-1) ?? texts.not_sent);
    return items;
  }

  private async relatedSelection(relation: NonNullable<NonNullable<Plan["set"]>["relations"]>[number]): Promise<void> {
    const { parent, child } = relation;
    const edge = canonicalJson(relation);
    if (this.relatedEdges.has(edge)) return;
    const native = [...relation.ancestors ?? [], child];
    for (let index = 1; index < native.length; index++) await this.nestedSelection(native[index]!, native[index - 1]!);
    const step = planStep(this.run, sourceRef(this.run, child));
    let selected = this.run.selections.get(child);
    if (selected === undefined && step !== undefined) {
      await this.resolveStep(step);
      selected = this.run.selections.get(step.key);
    }
    const parents = this.run.selections.get(parent);
    const unresolved = (pair?: { readonly parent: string; readonly child: string }): RunStop => new RunStop(stops.relationship_unresolved, texts.relationship_unresolved, undefined, undefined, { parent, child, ...(pair === undefined ? {} : { pair }) });
    if (selected === undefined || parents === undefined) throw unresolved();
    const ownerValues = (owner: OuterRecord | undefined): Map<string, JsonValue> => {
      const values = new Map<string, JsonValue>();
      for (let at = owner; at; at = at.outer) values.set(sourceRef(this.run, at.ref), at.identity);
      return values;
    };
    const parentRefs = new Set((parents.owners ?? []).flatMap((owner) => [...ownerValues(owner).keys()]));
    const childRefs = new Set((selected.owners ?? []).flatMap((owner) => [...ownerValues(owner).keys()]));
    const common = [...parentRefs].filter((ref) => childRefs.has(ref)).sort();
    const scopeKey = (selection: Selection, index: number): string => {
      const values = ownerValues(selection.owners?.[index]);
      return canonicalJson(common.map((ref) => [ref, values.get(ref) ?? null]));
    };
    const grouped = (selection: Selection, indices: readonly number[]): Map<string, number[]> => {
      const groups = new Map<string, number[]>();
      for (const index of indices) {
        const key = scopeKey(selection, index);
        const group = groups.get(key) ?? [];
        group.push(index);
        groups.set(key, group);
      }
      return groups;
    };
    const records: unknown[] = [];
    const identities: JsonValue[] = [];
    const names: string[] = [];
    const owners: OuterRecord[] = [];
    const seen = new Set<string>();
    const append = (outer: number, inner: number): void => {
      const key = canonicalJson([outer, inner]);
      if (seen.has(key)) return;
      seen.add(key);
      records.push(selected!.records[inner]);
      identities.push(selected!.identities[inner]!);
      names.push(selected!.names[inner] ?? "");
      owners.push({ ref: parent, record: parents.records[outer], identity: parents.identities[outer]!, name: parents.names[outer] ?? "", ...(parents.owners?.[outer] === undefined ? {} : { outer: parents.owners[outer] }) });
    };
    if (relation.pairs === undefined) {
      const children = grouped(selected, [...selected.records.keys()]);
      for (const outer of parents.records.keys()) for (const inner of children.get(scopeKey(parents, outer)) ?? []) append(outer, inner);
    } else {
      const endpoints = (selection: Selection, value: string): Map<string, number[]> => {
        const exact = selection.identities.flatMap((identity, index) => String(identity) === value ? [index] : []);
        return grouped(selection, exact.length ? exact : selection.names.flatMap((name, index) => normalized(name) === normalized(value) ? [index] : []));
      };
      for (const pair of relation.pairs) {
        const left = endpoints(parents, pair.parent);
        const right = endpoints(selected, pair.child);
        if (!left.size || left.size !== right.size) throw unresolved(pair);
        for (const [key, outer] of left) {
          const inner = right.get(key);
          if (outer.length !== 1 || inner?.length !== 1) throw unresolved(pair);
          append(outer[0]!, inner[0]!);
        }
      }
    }
    this.run.selections.set(child, { ...selected, records, identities, names, owners });
    this.relatedEdges.add(edge);
  }

  private itemsForSet(set: NonNullable<Plan["set"]>): RunItem[] {
    const owners = this.run.selections.get(set.ref)?.owners;
    const selection = this.run.selections.get(set.ref);
    const step = planStep(this.run, sourceRef(this.run, set.ref));
    const files = this.fileItems.get(sourceRef(this.run, set.ref));
    if (files !== undefined) return files.map((item) => ({ ...item, steps: new Map() }));
    if (selection === undefined || step?.source === undefined) throw new RunStop(stops.stalled, texts.not_sent);
    const writers = this.goals().filter((goal) => goal.effect === effects.write && !runsOnce(this.run, goal.key) && (!this.plan.sets || goal.repeat === set.ref));
    const reasons = selection.records.map((record) => {
      const origin = recordOrigin(this.run, record);
      const refused = origin === undefined ? undefined : writers.find((goal) => !origin.writes.includes(goal.operation));
      return origin === undefined || refused === undefined ? undefined : { found_through: origin.operation, reason: interleave(texts.withheld, [origin.operation, refused.operation]) };
    });
    this.run.withheld = this.run.withheld.concat(reasons.flatMap((entry, index): Withheld[] => entry === undefined ? [] : [{ name: selection.names[index] ?? "", id: selection.identities[index] ?? null, ...entry }]));
    if (!set.fills) {
      return selection.records.map((record, index) => {
        const owner = owners?.[index];
        const name = selection.names[index] ?? "";
        return { index, name: owner === undefined ? name : interleave(texts.nested_item, [name, owner.name]), record, identity: selection.identities[index]!, ...(owner === undefined ? {} : { outer: owner }), ...(reasons[index] === undefined ? {} : { withheld: reasons[index].reason }), steps: new Map() };
      });
    }
    const input = this.input(set.ref) ?? this.input(sourceRef(this.run, set.ref));
    const member = input === undefined ? undefined : this.memberDocument(input);
    const many = member?.[KEYS.many];
    const maxItems = many?.[KEYS.max_items];
    const shared = many === undefined ? 0 : this.sharedCount(set.step, many);
    if (maxItems !== undefined && maxItems - shared < 1) throw new RunStop(stops.element_limit, interleave(texts.shared_limit_reached, [String(maxItems)]));
    const size = maxItems === undefined ? selection.records.length : maxItems - shared;
    const kept = selection.records.map((_, index) => index).filter((index) => reasons[index] === undefined);
    const sendable: Selection = kept.length === selection.records.length ? selection : { ...selection, records: kept.map((index) => selection.records[index]), identities: kept.map((index) => selection.identities[index]!), names: kept.map((index) => selection.names[index] ?? ""), ...(owners === undefined ? {} : { owners: kept.map((index) => owners[index]!) }) };
    return this.batches(set.ref, sendable, size, kept);
  }

  private targetOrigin(goal: PlanStep, item: RunItem): RecordOrigin | undefined {
    for (const input of this.plan.inputs) {
      if (input.step !== goal.key) continue;
      const ref = input.binding?.kind === bindings.context ? input.binding.ref : input.ref;
      for (const record of this.anchorRecords(ref, item)?.records ?? []) {
        const origin = recordOrigin(this.run, record);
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

  private verifyReusedScopes(goal: PlanStep, item: RunItem): void {
    for (const input of this.plan.inputs) {
      if (input.step !== goal.key || input.binding?.kind !== bindings.same_as) continue;
      const source = this.memberDocument(input)?.[KEYS.source];
      if (!isIdentitySource(source)) continue;
      let original = this.input(input.binding.ref);
      while (original?.binding?.kind === bindings.same_as) original = this.input(original.binding.ref);
      if (!original) continue;
      const producer = resultItem(this.run, item, original.step) ?? item;
      for (const context of source[KEYS.context] ?? []) {
        const from = context[KEYS.from];
        if (from === undefined) continue;
        const used = this.input(original.ref + refSeparator + context[KEYS.input]);
        const requested = this.input(goal.key + refSeparator + from);
        if (!used || !requested) continue;
        const earlier = this.resolveBinding(used, used.binding, producer);
        const current = this.resolveBinding(requested, requested.binding, item);
        if (earlier !== undefined && current !== undefined && canonicalJson(earlier) !== canonicalJson(current)) {
          throw new RunStop(stops.selection_scope_mismatch, texts.selection_scope_mismatch, undefined, undefined,
            { input: input.ref, same_as: original.ref, owner_input: requested.ref, selected_owner: String(earlier), requested_owner: String(current) });
        }
      }
    }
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
        throw new RunStop(stops.outside_list_target, interleave(texts.outside_list_target, [String(report.id), report.collection, recordRead === undefined ? texts.no_record_read : probeText(recordRead), goal.operation]));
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
    if (this.orderedScopes()) {
      const shared = this.plan.set?.once?.length ? this.run.once ??= { index: 0, name: "", steps: new Map() } : undefined;
      let stalled = false;
      for (const goal of goals) {
        const due = runsOnce(this.run, goal.key) ? shared === undefined ? [] : [shared] : items.filter((item) => appliesToItem(goal, item));
        const waiting = await this.walkRange(goals, due, shared, undefined, goal);
        if (waiting === undefined) return;
        stalled ||= waiting;
        this.ownSelections([goal], due);
        if (stalled) break;
      }
      this.finishWalk(goals, items, stalled);
      return;
    }
    const stalled = await this.walkRange(goals, once === undefined ? items : [once, ...items], once);
    if (stalled === undefined) return;
    this.ownSelections(goals, once === undefined ? items : [once, ...items]);
    this.finishWalk(goals, items, stalled);
  }

  private async walkRange(allGoals: readonly PlanStep[], items: readonly RunItem[], once: RunItem | undefined, stage?: ReviewedStage, only?: PlanStep): Promise<boolean | undefined> {
    const pending: PendingWrite[] = [];
    let stalled = false;
    const records = this.run.recordRun !== undefined;

    for (const item of items) {
      const goals = item === once ? allGoals.filter((step) => runsOnce(this.run, step.key)) : item.setRef ? allGoals.filter((step) => appliesToItem(step, item) || runsOnce(this.run, step.key) || resultItem(this.run, item, step.key) !== undefined) : allGoals;
      let held = false;
      for (const [position, goal] of goals.entries()) {
        if (only !== undefined && goal !== only) continue;
        if (runsOnce(this.run, goal.key) !== (item === once)) continue;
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
        const waitsOn = goals.slice(0, position).filter((_, index) => earlier[index]?.outcome === outcomes.awaiting_confirmation).map((step) => step.key);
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
          if (current?.outcome === outcomes.awaiting_confirmation) throw this.review.changedReview(goal.key, item);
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
        this.verifyReusedScopes(goal, item);
        if (item.steps.get(goal.key) === undefined) this.takenRecords(goal, item);
        if (goal.effect === effects.read) {
          if (waitsOn.length) { stalled = true; break; }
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
            const origin = recordOrigin(this.run, record);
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
          if (current?.outcome === outcomes.awaiting_confirmation) throw this.review.changedReview(goal.key, item);
          stalled = true;
          break;
        }
        if (confirmed !== undefined || approved !== undefined) {
          if (waitsOn.length) { stalled = true; break; }
          if (records) {
            this.unlistedTarget(goal, item);
            if (this.targetOrigin(goal, item) !== undefined) throw this.review.changedReview(goal.key, item);
          }
          await this.throttle();
          const composed = confirmed?.composed ?? await this.compose(goal.operation, values, item.name, this.reviewKey(key), item.localFile);
          if (approved !== undefined) {
            if ((records ? composed.review_sha256 ?? composed.sha256 : composed.review_sha256) !== approved.review_sha256 || composed.sha256 !== approved.sha256 || records && this.review.requestTargetProof(goal.key, item) !== approved.targetProof) {
              this.deps.invoker.release(composed);
              throw this.review.changedReview(goal.key, item);
            }
            if (this.deps.invoker.uncertain(composed, this.context)) {
              this.deps.invoker.release(composed);
              throw new RunStop(stops.uncertain_earlier, uncertainMessage, undefined, undefined, this.deps.invoker.uncertainDecision?.(composed, this.context));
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
          await this.tokens.written();
          await this.deps.disk?.progress(this.run.id, { event: disk.events.sending, ...progressPlace(this.run, item, goal.key), sha256: composed.sha256 });
          this.run.in_flight = { item, step: goal.key };
          try { outcome = await this.deps.invoker.send(composed, this.context, this.signal, { project: this.run.projection }); }
          catch (error) {
            if (approved === undefined) throw error;
            outcome = { status: invoked.uncertain as InvocationStatus, sent: true, error: { [errorMembers.detail]: texts.uncertain } };
          } finally { delete this.run.in_flight; }
          if (this.unsigned(outcome)) {
            if (approved !== undefined) stage!.approved.set(key, approved);
            this.run.sent = sentBefore;
            await this.deps.disk?.progress(this.run.id, { event: disk.events.settled, ...progressPlace(this.run, item, goal.key), result: { outcome: outcomes.not_sent, note: texts.sign_in_not_sent } });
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
        const composed = await this.compose(goal.operation, values, item.name, this.reviewKey(key), item.localFile);
        if (this.deps.invoker.uncertain(composed, this.context)) {
          this.deps.invoker.release(composed);
          throw new RunStop(stops.uncertain_earlier, uncertainMessage, undefined, undefined, this.deps.invoker.uncertainDecision?.(composed, this.context));
        }
        const write: PendingWrite = { step: goal.key, item: item.index, composed, ...(waitsOn.length ? { after: waitsOn } : {}), ...(this.forms.get(goal.operation)?.accepted_only === true && this.trackedBy(goal) === undefined ? { accepted_only: true as const } : {}) };
        if (stage === undefined) pending.push(write);
        else {
          try {
            const reviewed = this.review.reviewWrite(write, item, records);
            this.review.addReview(stage, key, reviewed);

          } finally { this.deps.invoker.release(composed); }
        }
        item.steps.set(goal.key, { outcome: outcomes.awaiting_confirmation });
      }
    }
    if (records && stage?.phase === phases.review) {
      const item = items[0]!;
      const goals = allGoals.filter((step) => appliesToItem(step, item) || runsOnce(this.run, step.key));
      const rehearsals = goals.flatMap((goal) => {
        const write = runsOnce(this.run, goal.key) === (item === once) ? stage.approved.get(goal.key + refSeparator + String(item.index)) : undefined;
        return write === undefined ? [] : [write];
      });
      if (rehearsals.length) await this.rehearse(goals, items, rehearsals);
    }
    if (pending.length) {
      this.ownSelections(allGoals, items);
      await this.rehearse(allGoals, items, pending);
      this.review.confirm(pending);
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
    const done = active.every((item) => goals.every((goal) => !appliesToItem(goal, item) || this.settled(this.held(item, goal.key)))) && goals.filter((goal) => runsOnce(this.run, goal.key)).every((goal) => this.settled(this.held(this.run.once, goal.key)));
    const failed = active.filter((item) => this.failedRecord(item));
    if (!done && failed.length) {
      this.run.status = statuses.failed;
      this.run.stop = { reason: stops.records_failed, detail: interleave(texts.records_failed, [String(failed.length), String(active.length)]) };
      return;
    }
    this.run.status = done ? statuses.completed : statuses.stopped;
    const unfollowed = active.filter((item) => goals.some((goal) => ending.includes(this.held(item, goal.key)?.outcome ?? "")) && !goals.every((goal) => !appliesToItem(goal, item) || this.settled(this.held(item, goal.key))));
    if (!done && unfollowed.length) this.run.stop = { reason: stops.steps_after_accepted, detail: interleave(texts.steps_after_accepted, [String(unfollowed.length), String(active.length)]) };
    else if (!done && stalled) this.run.stop = { reason: stops.stalled, detail: texts.not_sent };
  }

  private ownSelections(goals: readonly PlanStep[], items: readonly RunItem[]): void {
    for (const goal of goals) {
      const gathered = this.run.ownReads.get(goal.key);
      if (goal.own === undefined || gathered === undefined) continue;
      const due = items.filter((item) => appliesToItem(goal, item) && item.withheld === undefined && runsOnce(this.run, goal.key) === (item === this.run.once));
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
    return { status: invoked.completed as InvocationStatus, sent: true, complete: read.complete, result: { records: records.slice(0, shown) as JsonValue, total: read.records.length, ...(whole === undefined ? {} : { records_read: whole }), ...(records.length > shown ? { records_listed: shown, rest: interleave(texts.records_rest, [String(shown), String(records.length), String(shown)]) } : {}), list_complete: read.complete, ...(read.first_page_only ? { first_page_only: true } : {}), ...(read.in_kind === undefined ? {} : { in_kind: read.in_kind as unknown as JsonValue, in_kind_complete: kinComplete(read), in_kind_only: read.records.filter((record) => recordOrigin(this.run, record) !== undefined).length }) } };
  }

  private tracked(goal: PlanStep): boolean {
    return this.plan.inputs.some((input) => input.step === goal.key && input.binding?.kind === bindings.hand_over && input.binding.state !== undefined);
  }

  private trackedBy(producer: PlanStep): PlanStep | undefined {
    const consumer = this.plan.inputs.find((input) => input.binding?.kind === bindings.hand_over && input.binding.step === producer.key && input.binding.state !== undefined);
    return consumer === undefined ? undefined : planStep(this.run, consumer.step);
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
    const sent = this.memberValues(producer, resultItem(this.run, item, producer));
    const entries: MemberValue[] = [];
    for (const binding of state[KEYS.context]) {
      const at = binding[KEYS.from_producer].indexOf(addresses.separator);
      const section = binding[KEYS.from_producer].slice(0, at);
      const path = binding[KEYS.from_producer].slice(at + addresses.separator.length);
      let value: unknown;
      if (section === addresses.response_section) value = readPath(result?.body, path.split(addresses.member_separator));
      else if (section === addresses.header_section) value = this.tokens.locationValue(result?.headers?.[path.toLowerCase()], state[KEYS.operation], binding[KEYS.input]);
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
    const reader = outcome.status === invoked.accepted ? this.deps.acceptedReads?.readOnPath(goal.operation) : undefined;
    const location = outcome.headers?.[headerNames.location];
    const located = outcome.status === invoked.accepted && location !== undefined ? this.deps.acceptedReads?.readAt(location) : undefined;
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
    if (outcome.status === invoked.accepted) this.tokens.handleTokens(item, goal);
    if (outcome.status === invoked.completed) this.returned(item, goal);
  }

  private returned(item: RunItem, goal: PlanStep): void {
    const result = item.steps.get(goal.key);
    if (result === undefined) return;
    const values: Returned[] = [];
    for (const input of this.plan.inputs) {
      if (input.binding?.kind !== bindings.hand_over || input.binding.step !== goal.key) continue;
      try {
        const value = this.tokens.extract(input, goal.key, input.binding.returns, result);
        if (typeof value === "string" || typeof value === "number") values.push({ ref: input.ref, value });
      } catch { continue; }
    }
    if (values.length) result.returned = values;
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
      for (const goal of this.goals()) if (runsOnce(this.run, goal.key) === (item === this.run.once)) stage.approved.delete(goal.key + refSeparator + String(item.index));
    }
    for (const later of this.goals()) if (appliesToItem(later, item) && !runsOnce(this.run, later.key) && !item.steps.has(later.key)) item.steps.set(later.key, { outcome: outcomes.not_sent, note });
  }

  private passed(result: StepResult | undefined): boolean {
    return this.run.on_failure !== undefined && result !== undefined && passable.includes(result.outcome);
  }

  private failedRecord(item: RunItem): boolean {
    return [...item.steps.values()].some((result) => this.passed(result));
  }

  private passOver(item: RunItem, goal: PlanStep, outcome: InvocationOutcome): boolean {
    if (this.run.on_failure === undefined || !passable.includes(outcome.status) || runsOnce(this.run, goal.key)) { this.halt(item, goal, outcome); return false; }
    this.endRecord(item, texts.record_skipped);
    return true;
  }

  private release(note: string, item?: RunItem): void {
    for (const [key, write] of this.run.confirmed) {
      if (item !== undefined && (write.item !== item.index || runsOnce(this.run, write.step))) continue;
      this.deps.invoker.release(write.composed);
      this.run.confirmed.delete(key);
    }
    for (const other of item === undefined ? [...this.run.once === undefined ? [] : [this.run.once], ...this.run.items ?? []] : [item]) for (const result of other.steps.values()) if (result.outcome === outcomes.awaiting_confirmation) { result.outcome = outcomes.not_sent; result.note = note; }
  }

  private halt(item: RunItem, goal: PlanStep, outcome: InvocationOutcome): void {
    if (outcome.status === invoked.in_progress && (outcome.continuation !== undefined || goal.effect === effects.read)) {
      this.run.status = statuses.paused;
      this.run.stop = { reason: outcome.status, detail: goal.key };
      return;
    }
    this.run.status = outcome.status === invoked.failed || outcome.status === invoked.refused ? statuses.failed : statuses.stopped;
    const where = item.name.length ? interleave(texts.step_item, [goal.key, item.name]) : goal.key;
    this.run.stop = { reason: outcome.status, detail: where };
    this.release(texts.not_sent);
  }
}
