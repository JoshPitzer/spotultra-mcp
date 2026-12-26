import type { PlanStep } from "../planning/execution-contract.js";
import { executionConfig, type InvocationOutcome } from "@spotultra/server-core";
import type { ProgressItem, RunProgressState } from "./state.js";
import { RunStop } from "./run-errors.js";
import { runsConfig } from "./config.js";
import type { PendingValue } from "./types.js";
import type { MemberValue } from "./values.js";
import type { OwnListsFetched, OwnStepRead, RunOwnLists } from "./execution-own-lists.js";
import type { RunSelection } from "./execution-selection.js";
import type { RunTrackedReads } from "./execution-tracked-reads.js";
import { TraversalOutcome, type RunStepResults, type PassGoneParent, type PassOverStep } from "./execution-step-results.js";

const { outcomes } = runsConfig.codes;
const invoked = executionConfig.invoke.statuses;

export class RunReadStep {
  constructor(private readonly progress: Pick<RunProgressState, "flight" | "clearFlight">, private readonly ownLists: Pick<RunOwnLists, "asked" | "fetch" | "match" | "outcome" | "stepLists" | "handedBody">, private readonly selection: Pick<RunSelection, "holds">, private readonly trackedReads: Pick<RunTrackedReads, "tracked" | "read" | "unfinished">, private readonly results: Pick<RunStepResults, "record" | "settle">, private readonly passOver: PassOverStep, private readonly passGone: PassGoneParent) {}

  async execute(item: ProgressItem, goal: PlanStep, values: Record<string, unknown>, entries: MemberValue[], waitsOn: readonly string[], awaited: readonly PendingValue[]): Promise<TraversalOutcome> {
    const tracked = this.trackedReads.tracked(goal);
    const asked = this.ownLists.asked(goal, tracked);
    if (waitsOn.length) {
      if (awaited.length === 0 || tracked || asked.length > 0) return TraversalOutcome.Stall;
      item.steps.set(goal.key, { outcome: outcomes.awaiting_confirmation });
      return TraversalOutcome.Continue;
    }
    let fetched: OwnListsFetched | undefined;
    let outcome: InvocationOutcome | undefined;
    this.progress.flight(item, goal.key);
    try {
      if (asked.length === 0) outcome = await this.trackedReads.read(goal, item, values);
      else {
        outcome = tracked ? await this.trackedReads.unfinished(goal, item, values) : undefined;
        if (outcome === undefined) fetched = await this.ownLists.fetch(goal, asked, values, entries);
      }
    } catch (error) {
      this.progress.clearFlight();
      if (asked.length > 0 && error instanceof RunStop && error.outcome !== undefined) {
        this.results.record(item, goal, error.outcome);
        await this.results.settle(item, goal);
        if (this.passGone(item, goal, error.outcome)) return TraversalOutcome.Break;
      }
      throw error;
    }
    const own = fetched === undefined ? undefined : await this.ownLists.match(item, goal, fetched, entries);
    this.progress.clearFlight();
    const settled = own === undefined ? outcome! : this.ownLists.outcome(own);
    this.results.record(item, goal, settled, own === undefined ? undefined : this.ownLists.handedBody(own));
    if (own !== undefined) this.keep(item, goal, own);
    await this.results.settle(item, goal);
    if (settled.status !== invoked.completed) return this.passOver(item, goal, settled) ? TraversalOutcome.Break : TraversalOutcome.Return;
    return TraversalOutcome.Continue;
  }

  private keep(item: ProgressItem, goal: PlanStep, own: OwnStepRead): void {
    const result = item.steps.get(goal.key)!;
    if (!own.single) { result.lists = this.ownLists.stepLists(own); return; }
    const [list] = own.asked;
    result.records = list!.shown;
    result.list_complete = list!.read.complete;
    if (this.selection.holds(goal)) result.held = [...list!.read.records];
  }
}
