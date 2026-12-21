import type { PlanStep } from "../planning/execution-contract.js";
import { KEYS, executionConfig, interleave, isObject, resolveSelect, selectedRecord, type InvocationOutcome, type InvocationStatus, type JsonValue } from "@spotultra/server-core";
import type { ProgressItem, ReadStepCapability, RunProgressState } from "./state.js";
import { runsConfig } from "./config.js";
import { recordOrigin } from "./run-facts.js";
import { restatedMembers, withoutRestated } from "./restated-inputs.js";
import { kinComplete } from "./match.js";
import { RunStop } from "./run-errors.js";
import type { ListRead, OwnRead } from "./types.js";
import type { MemberValue } from "./values.js";
import type { RunCatalog } from "./execution-catalog.js";
import type { RunLists } from "./execution-lists.js";
import type { RunSelection } from "./execution-selection.js";
import type { RunTrackedReads } from "./execution-tracked-reads.js";
import { TraversalOutcome, type RunStepResults, type PassGoneParent, type PassOverStep } from "./execution-step-results.js";

const { limits, texts } = runsConfig;
const invoked = executionConfig.invoke.statuses;
const argumentNames = executionConfig.arguments;

export class RunReadStep {
  constructor(private readonly run: ReadStepCapability, private readonly progress: Pick<RunProgressState, "flight" | "clearFlight">, private readonly catalog: Pick<RunCatalog, "ownList" | "preparedForm">, private readonly lists: Pick<RunLists, "readList">, private readonly selection: Pick<RunSelection, "matching" | "holds">, private readonly trackedReads: Pick<RunTrackedReads, "tracked" | "read">, private readonly results: Pick<RunStepResults, "record" | "settle">, private readonly passOver: PassOverStep, private readonly passGone: PassGoneParent) {}

  async execute(item: ProgressItem, goal: PlanStep, values: Record<string, unknown>, entries: MemberValue[], waitsOn: readonly string[]): Promise<TraversalOutcome> {
    if (waitsOn.length) return TraversalOutcome.Stall;
    const list = this.trackedReads.tracked(goal) ? undefined : this.catalog.ownList(goal.operation);
    let read: ListRead | undefined;
    this.progress.flight(item, goal.key);
    try { read = list === undefined ? undefined : await this.lists.readList(goal.operation, list[KEYS.records], list[KEYS.paging], values, entries); }
    catch (error) {
      this.progress.clearFlight();
      if (error instanceof RunStop && error.outcome !== undefined) {
        this.results.record(item, goal, error.outcome);
        await this.results.settle(item, goal);
        if (this.passGone(item, goal, error.outcome)) return TraversalOutcome.Break;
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
    const selected = read === undefined ? [] : this.selected(goal);
    const restated = read === undefined || selected.length > 0 ? [] : restatedMembers(list!, this.run.plan.inputs.filter((input) => input.step === goal.key), entries, item.identity);
    const shown = read === undefined ? undefined : read.records.map((record) => {
      const view = withoutRestated(selectedRecord(record, list![KEYS.records], selected), restated);
      const origin = recordOrigin(this.run, record);
      if (origin !== undefined && view !== record && isObject(view)) this.run.origins.set(view, origin);
      return view;
    });
    let outcome: InvocationOutcome;
    try { outcome = read === undefined ? await this.trackedReads.read(goal, item, values) : this.listOutcome(goal.key, read, shown!, goal.own !== undefined && goal.own.where.length > 0 ? whole : undefined); }
    finally { this.progress.clearFlight(); }
    this.results.record(item, goal, outcome);
    if (read !== undefined) { const result = item.steps.get(goal.key)!; result.records = shown!; result.list_complete = read.complete; if (this.selection.holds(goal)) result.held = [...read.records]; }
    await this.results.settle(item, goal);
    if (outcome.status !== invoked.completed) return this.passOver(item, goal, outcome) ? TraversalOutcome.Break : TraversalOutcome.Return;
    return TraversalOutcome.Continue;
  }

  private selected(goal: PlanStep): readonly string[] {
    const select = this.run.projection[argumentNames.select];
    const stated = Array.isArray(select) ? select.filter((path): path is string => typeof path === "string") : [];
    const selectable = this.catalog.preparedForm(goal.operation)?.selectable;
    return selectable === undefined ? stated : resolveSelect(selectable, stated).paths;
  }

  private listOutcome(step: string, read: ListRead, records: readonly unknown[], whole?: number): InvocationOutcome {
    const asked = this.run.projection[argumentNames.max_items];
    const shown = typeof asked === "number" ? asked : limits.read_default_limit;
    return { status: invoked.completed as InvocationStatus, sent: true, complete: read.complete, ...(read.beside === undefined ? {} : { body: read.beside }), result: { records: records.slice(0, shown) as JsonValue, total: read.records.length, ...(whole === undefined ? {} : { records_read: whole }), ...(records.length > shown ? { records_listed: shown, rest: interleave(texts.records_rest, [String(shown), String(records.length), this.run.id, step, String(shown)]) } : {}), ...(read.complete ? {} : { list_complete: false }), ...(read.first_page_only ? { first_page_only: true } : {}), ...(read.in_kind === undefined ? {} : { in_kind: read.in_kind as unknown as JsonValue, in_kind_complete: kinComplete(read), in_kind_only: read.records.filter((record) => recordOrigin(this.run, record) !== undefined).length }) } };
  }
}
