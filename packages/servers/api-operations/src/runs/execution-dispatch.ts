import type { RunLifecycle } from "./lifecycle.js";
import type { RunProgressState, ProgressItem, RunCapability, StageProgress } from "./state.js";
import { appliesToItem, resultItem, progressPlace, recordOrigin, runsOnce, planStep } from "./run-facts.js";
import { RunStop } from "./run-errors.js";
import { KEYS, catalogConfig, executionConfig, interleave, isObject, readPath, resolveSelect, selectedRecord, shared, sourcesConfig, type InvocationContext, type InvocationOutcome, type InvocationStatus, type JobState, type JsonValue, type Sleep } from "@spotultra/server-core";
import { bindings, states, type PlanStep } from "../planning/index.js";
import { runsConfig } from "./config.js";
import { carried, kinComplete } from "./match.js";
import type { ListRead, OwnRead, PendingWrite, Returned, ReviewedStage } from "./types.js";
import { assemble, type MemberValue } from "./values.js";
import { planningConfig } from "../planning/config.js";
import type { RunnerDependencies } from "./runner-types.js";
import { handable, RunTokens } from "./tokens.js";
import type { RunReview } from "./review.js";
import type { RunCatalog } from "./execution-catalog.js";
import { type RunInputs, Waiting } from "./execution-inputs.js";
import type { RunLists } from "./execution-lists.js";
import type { RunSelection } from "./execution-selection.js";
import type { RunTransport } from "./execution-transport.js";
import { executionHeld, executionGoals, executionPassed, executionInterrupted, executionUnsigned, executionSignInPause } from "./execution-facts.js";

const { codes, disk, limits, members, texts } = runsConfig;
const { addresses } = sourcesConfig;
const statuses = codes.statuses;
const outcomes = codes.outcomes;
const stops = codes.stop_reasons;
const phases = codes.phases;
const errorMembers = members.error;
const invoked = executionConfig.invoke.statuses;
const effects = catalogConfig.effects;
const argumentNames = executionConfig.arguments;
const headerNames = shared.http.headers;
const refSeparator = planningConfig.refs.separator;
const uncertainMessage = executionConfig.invoke.uncertain_message;
const passable: readonly string[] = [invoked.failed, invoked.refused];
const ending: readonly string[] = [invoked.accepted];

export class RunDispatch {
  nextWriteAt = 0;

  constructor(private readonly deps: Pick<RunnerDependencies, "invoker" | "disk" | "acceptedReads">, private readonly run: RunCapability<"ownReads" | "origins" | "notes">, private readonly progress: Pick<RunProgressState, "flight" | "clearFlight" | "sent" | "withheld" | "item">, private readonly lifecycle: Pick<RunLifecycle, "status" | "stop">, private readonly context: InvocationContext, private readonly signal: AbortSignal, private readonly now: () => number, private readonly sleep: Sleep, private readonly catalog: RunCatalog, private readonly inputs: RunInputs, private readonly lists: RunLists, private readonly selection: RunSelection, private readonly transport: RunTransport, private readonly tokens: RunTokens, private readonly review: RunReview) {}

  private async settle(item: ProgressItem, goal: PlanStep): Promise<void> {
    await this.tokens.written();
    const result = item.steps.get(goal.key);
    if (this.deps.disk === undefined || result === undefined) return;
    const { continuation: _continuation, ...kept } = result;
    await this.deps.disk.progress(this.run.id, { event: disk.events.settled, ...progressPlace(this.run, item, goal.key), result: kept });
  }

  private reviewKey(key: string): string {
    return JSON.stringify([this.run.id, key]);
  }

  async walkRange(allGoals: readonly PlanStep[], items: readonly ProgressItem[], once: ProgressItem | undefined, stage?: StageProgress<ReviewedStage>, only?: PlanStep): Promise<boolean | undefined> {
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
        if (executionPassed(this.run, current)) break;
        const earlier = goals.slice(0, position).map((step) => executionHeld(this.run, item, step.key));
        if (earlier.some((result) => result !== undefined && ending.includes(result.outcome)) && !this.tracked(goal)) { this.endRecord(item, texts.after_accepted); break; }
        if (earlier.some((result) => result === undefined || result.outcome !== invoked.completed && result.outcome !== outcomes.awaiting_confirmation && !(result.outcome === invoked.accepted && this.tracked(goal)))) { stalled = true; break; }
        const waitsOn = goals.slice(0, position).filter((_, index) => earlier[index]?.outcome === outcomes.awaiting_confirmation).map((step) => step.key);
        if (current?.outcome === invoked.in_progress && current.continuation !== undefined) {
          this.progress.flight(item, goal.key);
          let outcome: InvocationOutcome;
          try { outcome = await this.deps.invoker.resume(current.continuation, this.context, this.signal, { project: this.run.projection }); }
          finally { this.progress.clearFlight(); }
          if (executionUnsigned(outcome)) throw executionSignInPause(outcome);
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
        if (!await this.selection.lookedUp(goal, item)) { stalled = true; break; }
        let entries: MemberValue[];
        try { entries = this.inputs.memberValues(goal.key, item); }
        catch (error) {
          if (error instanceof Waiting) { stalled = true; break; }
          throw error;
        }
        const unplaced: string[] = [];
        const values = assemble(entries, await this.catalog.slots(goal.operation), unplaced);
        const misplaced = unplaced.filter((member) => this.run.plan.inputs.find((input) => input.step === goal.key && input.member === member)?.state !== states.fixed);
        if (misplaced.length) throw new RunStop(stops.value_unplaceable, interleave(texts.value_unplaceable, [[...new Set(misplaced)].join(texts.list_separator), goal.operation]));
        this.inputs.verifyReusedScopes(goal, item);
        if (item.steps.get(goal.key) === undefined) this.inputs.takenRecords(goal, item);
        if (goal.effect === effects.read) {
          if (waitsOn.length) { stalled = true; break; }
          const list = this.tracked(goal) ? undefined : this.catalog.ownList(goal.operation);
          let read: ListRead | undefined;
          this.progress.flight(item, goal.key);
          try { read = list === undefined ? undefined : await this.lists.readList(goal.operation, list[KEYS.records], list[KEYS.paging], values, entries); }
          catch (error) {
            this.progress.clearFlight();
            if (error instanceof RunStop && error.outcome !== undefined) {
              this.record(item, goal, error.outcome);
              await this.settle(item, goal);
            }
            throw error;
          }
          const whole = read?.records.length;
          if (read !== undefined && goal.own !== undefined && goal.own.where.length > 0) {
            const matched = await this.selection.matching(goal, goal.own.source, read, goal.own.where, item.index);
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
          finally { this.progress.clearFlight(); }
          this.record(item, goal, outcome);
          if (read !== undefined) { const result = item.steps.get(goal.key)!; result.records = shown!; result.list_complete = read.complete; if (this.selection.holds(goal)) result.held = [...read.records]; }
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
            this.inputs.unlistedTarget(goal, item);
            if (this.inputs.targetOrigin(goal, item) !== undefined) throw this.review.changedReview(goal.key, item);
          }
          await this.throttle();
          const composed = confirmed?.composed ?? await this.transport.compose(goal.operation, values, item.name, this.reviewKey(key), item.localFile);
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
              throw executionInterrupted(this.signal);
            }
          }
          const sentBefore = this.run.sent;
          if (approved !== undefined) {
            this.review.dropApproved(stage!, key);
            this.progress.sent(true);
          }
          let outcome: InvocationOutcome;
          await this.tokens.written();
          await this.deps.disk?.progress(this.run.id, { event: disk.events.sending, ...progressPlace(this.run, item, goal.key), sha256: composed.sha256 });
          this.progress.flight(item, goal.key);
          try { outcome = await this.deps.invoker.send(composed, this.context, this.signal, { project: this.run.projection }); }
          catch (error) {
            if (approved === undefined) throw error;
            outcome = { status: invoked.uncertain as InvocationStatus, sent: true, error: { [errorMembers.detail]: texts.uncertain } };
          } finally { this.progress.clearFlight(); }
          if (executionUnsigned(outcome)) {
            if (approved !== undefined) this.review.restoreApproved(stage!, key, approved);
            this.progress.sent(sentBefore);
            await this.deps.disk?.progress(this.run.id, { event: disk.events.settled, ...progressPlace(this.run, item, goal.key), result: { outcome: outcomes.not_sent, note: texts.sign_in_not_sent } });
            throw executionSignInPause(outcome);
          }
          this.progress.sent(true);
          this.review.forgetConfirmed(key);
          if (outcome.continuation === undefined) this.deps.invoker.release(composed);
          if (outcome.retry_after_ms !== undefined) this.nextWriteAt = this.now() + outcome.retry_after_ms;
          this.record(item, goal, outcome);
          await this.settle(item, goal);
          if (outcome.status === invoked.accepted && this.trackedBy(goal) !== undefined || this.ends(goal, outcome)) continue;
          if (outcome.status !== invoked.completed) { if (this.passOver(item, goal, outcome)) break; return; }
          continue;
        }
        this.inputs.unlistedTarget(goal, item);
        const foreign = this.inputs.targetOrigin(goal, item);
        if (foreign !== undefined) {
          const reason = interleave(texts.withheld, [foreign.operation, goal.operation]);
          this.progress.withheld([{ name: item.name.length ? item.name : String(foreign.key), id: foreign.key, found_through: foreign.operation, reason }]);
          item.steps.set(goal.key, { outcome: outcomes.withheld, note: reason });
          throw new RunStop(stops.in_kind_only, reason);
        }
        const composed = await this.transport.compose(goal.operation, values, item.name, this.reviewKey(key), item.localFile);
        if (this.deps.invoker.uncertain(composed, this.context)) {
          this.deps.invoker.release(composed);
          throw new RunStop(stops.uncertain_earlier, uncertainMessage, undefined, undefined, this.deps.invoker.uncertainDecision?.(composed, this.context));
        }
        const write: PendingWrite = { step: goal.key, item: item.index, composed, ...(waitsOn.length ? { after: waitsOn } : {}), ...(this.catalog.preparedForm(goal.operation)?.accepted_only === true && this.trackedBy(goal) === undefined ? { accepted_only: true as const } : {}) };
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
      if (rehearsals.length) await this.inputs.rehearse(goals, items, rehearsals);
    }
    if (pending.length) {
      this.selection.ownSelections(allGoals, items);
      await this.inputs.rehearse(allGoals, items, pending);
      this.review.confirm(pending);
      return;
    }
    return stalled;
  }

  private selected(goal: PlanStep): readonly string[] {
    const select = this.run.projection[argumentNames.select];
    const stated = Array.isArray(select) ? select.filter((path): path is string => typeof path === "string") : [];
    const selectable = this.catalog.preparedForm(goal.operation)?.selectable;
    return selectable === undefined ? stated : resolveSelect(selectable, stated).paths;
  }

  private listOutcome(read: ListRead, records: readonly unknown[], whole?: number): InvocationOutcome {
    const asked = this.run.projection[argumentNames.max_items];
    const shown = typeof asked === "number" ? asked : limits.read_default_limit;
    return { status: invoked.completed as InvocationStatus, sent: true, complete: read.complete, ...(read.beside === undefined ? {} : { body: read.beside }), result: { records: records.slice(0, shown) as JsonValue, total: read.records.length, ...(whole === undefined ? {} : { records_read: whole }), ...(records.length > shown ? { records_listed: shown, rest: interleave(texts.records_rest, [String(shown), String(records.length), String(shown)]) } : {}), list_complete: read.complete, ...(read.first_page_only ? { first_page_only: true } : {}), ...(read.in_kind === undefined ? {} : { in_kind: read.in_kind as unknown as JsonValue, in_kind_complete: kinComplete(read), in_kind_only: read.records.filter((record) => recordOrigin(this.run, record) !== undefined).length }) } };
  }

  private tracked(goal: PlanStep): boolean {
    return this.run.plan.inputs.some((input) => input.step === goal.key && input.binding?.kind === bindings.hand_over && input.binding.state !== undefined);
  }

  private trackedBy(producer: PlanStep): PlanStep | undefined {
    const consumer = this.run.plan.inputs.find((input) => input.binding?.kind === bindings.hand_over && input.binding.step === producer.key && input.binding.state !== undefined);
    return consumer === undefined ? undefined : planStep(this.run, consumer.step);
  }

  private async trackedRead(goal: PlanStep, item: ProgressItem, values: Record<string, unknown>): Promise<InvocationOutcome> {
    const tracking = this.run.plan.inputs.find((input) => input.step === goal.key && input.binding?.kind === bindings.hand_over && input.binding.state !== undefined && executionHeld(this.run, item, input.binding.step)?.outcome === invoked.accepted);
    const state = tracking?.binding?.kind === bindings.hand_over ? tracking.binding.state : undefined;
    if (tracking === undefined || state === undefined || tracking.binding?.kind !== bindings.hand_over) return this.transport.read(goal.operation, values, true);
    const producer = tracking.binding.step;
    const poll = state[KEYS.operation] === goal.operation ? values : await this.stateValues(state, producer, item);
    for (;;) {
      const outcome = await this.transport.read(state[KEYS.operation], poll, state[KEYS.operation] === goal.operation);
      if (outcome.status !== invoked.completed) return outcome;
      const value = readPath(outcome.body, state[KEYS.member].slice(state[KEYS.member].indexOf(addresses.separator) + addresses.separator.length).split(addresses.member_separator));
      if (state[KEYS.succeeded].some((entry) => entry === value)) {
        const producerItem = resultItem(this.run, item, producer);
        const result = producerItem === undefined ? undefined : this.progress.item(producerItem).steps.get(producer);
        if (result !== undefined) result.outcome = invoked.completed;
        return state[KEYS.operation] === goal.operation ? outcome : this.transport.read(goal.operation, values, true);
      }
      if (state[KEYS.failed].some((entry) => entry === value)) return { status: invoked.failed as InvocationStatus, sent: true, error: { [errorMembers.detail]: interleave(texts.state_failed, [JSON.stringify(value)]) } };
      if (!state[KEYS.pending].some((entry) => entry === value)) throw new RunStop(stops.state_undetermined, interleave(texts.state_undetermined, [JSON.stringify(value)]));
      await this.sleep(limits.state_poll_delay_ms, this.signal);
    }
  }

  private async stateValues(state: JobState, producer: string, item: ProgressItem): Promise<Record<string, unknown>> {
    const producerItem = resultItem(this.run, item, producer);
    const result = producerItem === undefined ? undefined : this.progress.item(producerItem).steps.get(producer);
    const sent = this.inputs.memberValues(producer, resultItem(this.run, item, producer));
    const entries: MemberValue[] = [];
    for (const binding of state[KEYS.context]) {
      const at = binding[KEYS.from_producer].indexOf(addresses.separator);
      const section = binding[KEYS.from_producer].slice(0, at);
      const path = binding[KEYS.from_producer].slice(at + addresses.separator.length);
      let value: unknown;
      if (section === addresses.response_section) value = readPath(result?.body, path.split(addresses.member_separator));
      else if (section === addresses.header_section) value = this.tokens.headerValue(result?.headers, path, state[KEYS.operation], binding[KEYS.input]);
      else value = sent.find((entry) => entry.member === binding[KEYS.from_producer])?.value;
      if (value === undefined || value === null) throw new RunStop(stops.state_inputs_unbound, interleave(texts.state_inputs_unbound, [producer, state[KEYS.operation]]));
      entries.push({ member: binding[KEYS.input], value });
    }
    return assemble(entries, await this.catalog.slots(state[KEYS.operation]));
  }

  private async throttle(): Promise<void> {
    const wait = this.nextWriteAt - this.now();
    if (wait <= 0) return;
    if (this.run.fileRun === undefined && this.run.recordRun === undefined || this.run.notes.length < limits.max_names) this.run.notes.push(interleave(texts.throttled_pause, [String(wait)]));
    try { await this.sleep(wait, this.signal); }
    catch (error) {
      if ((this.run.fileRun !== undefined || this.run.recordRun !== undefined) && this.signal.aborted) throw executionInterrupted(this.signal);
      throw error;
    }
  }

  private record(item: ProgressItem, goal: PlanStep, outcome: InvocationOutcome): void {
    const reader = outcome.status === invoked.accepted ? this.deps.acceptedReads?.readOnPath(goal.operation) : undefined;
    const location = outcome.headers?.[headerNames.location];
    const located = outcome.status === invoked.accepted && location !== undefined ? this.deps.acceptedReads?.readAt(location) : undefined;
    const reads = located !== undefined ? interleave(texts.accepted_read_at, [located.operation.id, located.operation.name, Object.entries(located.values).map(([name, value]) => interleave(texts.accepted_read_value, [name, value])).join(texts.list_separator)]) : reader === undefined ? "" : interleave(texts.accepted_read_from, [reader.id, reader.name]);
    const note = outcome.status === invoked.uncertain ? texts.uncertain : outcome.status === invoked.accepted ? texts.accepted + reads : undefined;
    const carried = this.run.plan.proposed.some((entry) => entry.content !== undefined && entry.step === goal.key);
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

  private returned(item: ProgressItem, goal: PlanStep): void {
    const result = item.steps.get(goal.key);
    if (result === undefined) return;
    const values: Returned[] = [];
    for (const input of this.run.plan.inputs) {
      if (input.binding?.kind !== bindings.hand_over || input.binding.step !== goal.key) continue;
      try {
        const value = this.tokens.extract(input, goal.key, input.binding.returns, result);
        if (handable(value)) values.push({ ref: input.ref, value });
      } catch { continue; }
    }
    if (values.length) result.returned = values;
  }

  private ends(goal: PlanStep, outcome: InvocationOutcome): boolean {
    return goal.effect === effects.write && ending.includes(outcome.status) && this.trackedBy(goal) === undefined;
  }

  private endRecord(item: ProgressItem, note: string): void {
    this.release(note, item);
    const stage = this.run.fileRun ?? this.run.recordRun;
    if (stage?.phase === phases.send) {
      for (const goal of executionGoals(this.run)) if (runsOnce(this.run, goal.key) === (item === this.run.once)) this.review.dropApproved(stage, goal.key + refSeparator + String(item.index));
    }
    for (const later of executionGoals(this.run)) if (appliesToItem(later, item) && !runsOnce(this.run, later.key) && !item.steps.has(later.key)) item.steps.set(later.key, { outcome: outcomes.not_sent, note });
  }

  private passOver(item: ProgressItem, goal: PlanStep, outcome: InvocationOutcome): boolean {
    if (this.run.on_failure === undefined || !passable.includes(outcome.status) || runsOnce(this.run, goal.key)) { this.halt(item, goal, outcome); return false; }
    this.endRecord(item, texts.record_skipped);
    return true;
  }

  release(note: string, item?: ProgressItem): void {
    for (const [key, write] of this.run.confirmed) {
      if (item !== undefined && (write.item !== item.index || runsOnce(this.run, write.step))) continue;
      this.deps.invoker.release(write.composed);
      this.review.forgetConfirmed(key);
    }
    for (const other of item === undefined ? [...this.run.once === undefined ? [] : [this.run.once], ...this.run.items ?? []] : [item]) for (const result of this.progress.item(other).steps.values()) if (result.outcome === outcomes.awaiting_confirmation) { result.outcome = outcomes.not_sent; result.note = note; }
  }

  private halt(item: ProgressItem, goal: PlanStep, outcome: InvocationOutcome): void {
    if (outcome.status === invoked.in_progress && (outcome.continuation !== undefined || goal.effect === effects.read)) {
      this.lifecycle.status(statuses.paused);
      this.lifecycle.stop({ reason: outcome.status, detail: goal.key });
      return;
    }
    this.lifecycle.status(outcome.status === invoked.failed || outcome.status === invoked.refused ? statuses.failed : statuses.stopped);
    const where = item.name.length ? interleave(texts.step_item, [goal.key, item.name]) : goal.key;
    this.lifecycle.stop({ reason: outcome.status, detail: where });
    this.release(texts.not_sent);
  }
}
