import type { PlanStep } from "../planning/execution-contract.js";
import { catalogConfig, executionConfig, interleave, shared, type InvocationOutcome } from "@spotultra/server-core";
import type { ProgressItem, RunItemView, StepResultsCapability } from "./state.js";
import { runsConfig } from "./config.js";
import { progressPlace } from "./run-facts.js";
import type { StepResult } from "./types.js";
import type { AcceptedReads } from "./runner-types.js";
import type { RunDisk } from "./persistence-contracts.js";
import type { RunTokens } from "./tokens.js";
import type { RunReturnedValues } from "./execution-returned-values.js";

const { disk, texts } = runsConfig;
const invoked = executionConfig.invoke.statuses;
const headerNames = shared.http.headers;

export enum TraversalOutcome { Continue, Break, Stall, Return }
export type PassOverStep = (item: ProgressItem, goal: PlanStep, outcome: InvocationOutcome) => boolean;
export type PassGoneParent = (item: ProgressItem, goal: PlanStep, outcome: InvocationOutcome) => boolean;

export class RunStepResults {
  constructor(private readonly run: StepResultsCapability, private readonly disk: Pick<RunDisk, "progress"> | undefined, private readonly acceptedReads: AcceptedReads, private readonly tokens: Pick<RunTokens, "written" | "handleTokens">, private readonly values: Pick<RunReturnedValues, "collect" | "decide" | "lacking" | "outdated" | "require">) {}

  async settle(item: ProgressItem, goal: PlanStep): Promise<void> {
    await this.tokens.written();
    const result = item.steps.get(goal.key);
    if (result !== undefined) await this.keep(item, goal, result);
  }

  awaitValues(item: ProgressItem, goal: PlanStep): void {
    const result = item.steps.get(goal.key);
    if (result !== undefined) this.values.require(item, goal, result);
  }

  lacks(item: RunItemView, goal: PlanStep): boolean {
    const result = item.steps.get(goal.key);
    return result !== undefined && this.values.lacking(goal, result).length > 0;
  }

  outdated(item: RunItemView, goal: PlanStep): boolean {
    const result = item.steps.get(goal.key);
    return result !== undefined && this.values.outdated(goal, result);
  }

  keptInLists(item: RunItemView, goal: PlanStep): boolean {
    const result = item.steps.get(goal.key);
    return result?.records !== undefined || result?.lists !== undefined;
  }

  async collectAgain(item: ProgressItem, goal: PlanStep): Promise<void> {
    const { returned: _returned, collected: _collected, undecided: _undecided, lacking: _lacking, ...result } = item.steps.get(goal.key)!;
    item.steps.set(goal.key, result);
    this.values.collect(item, goal, result, result.body, result.result === undefined ? {} : { result: result.result });
    await this.keep(item, goal, result);
  }

  async decide(item: ProgressItem, goal: PlanStep, ref: string, token: string): Promise<void> {
    const result = item.steps.get(goal.key)!;
    this.values.decide(item, goal, result, ref, token);
    await this.keep(item, goal, result);
  }

  record(item: ProgressItem, goal: PlanStep, outcome: InvocationOutcome, handedBody: unknown = outcome.body): void {
    const reader = outcome.status === invoked.accepted ? this.acceptedReads.readOnPath(goal.operation) : undefined;
    const location = outcome.headers?.[headerNames.location];
    const located = outcome.status === invoked.accepted && location !== undefined ? this.acceptedReads.readAt(location) : undefined;
    const acted = outcome.status === invoked.accepted && located === undefined && reader === undefined ? this.acceptedReads.readOfRecord(goal.operation) : undefined;
    const reads = located !== undefined ? interleave(texts.accepted_read_at, [located.operation.id, located.operation.name, Object.entries(located.values).map(([name, value]) => interleave(texts.accepted_read_value, [name, value])).join(texts.list_separator)]) : reader !== undefined ? interleave(texts.accepted_read_from, [reader.id, reader.name]) : acted === undefined ? "" : interleave(texts.accepted_read_record, [acted.id, acted.name]);
    const refused = goal.effect === catalogConfig.effects.write && outcome.status === invoked.failed && outcome.error !== undefined;
    const note = refused ? texts.refused_write : outcome.status === invoked.uncertain ? texts.uncertain : outcome.status === invoked.accepted ? outcome.ended === true ? texts.accepted_ended : texts.accepted + reads : undefined;
    const carried = this.run.plan.proposed.some((entry) => entry.content !== undefined && entry.step === goal.key);
    const result: StepResult = {
      outcome: outcome.status,
      ...(outcome.http_status === undefined ? {} : { http_status: outcome.http_status }),
      ...(outcome.body === undefined ? {} : { body: outcome.body }),
      ...(outcome.headers === undefined ? {} : { headers: outcome.headers }),
      ...(outcome.located === undefined ? {} : { located: outcome.located }),
      ...(outcome.result === undefined || carried ? {} : { result: outcome.result }),
      ...(outcome.error === undefined ? {} : { error: outcome.error }),
      ...(outcome.continuation === undefined ? {} : { continuation: outcome.continuation }),
      ...(note === undefined ? {} : { note }),
    };
    item.steps.set(goal.key, result);
    if (outcome.status === invoked.accepted) this.tokens.handleTokens(item, goal);
    if (outcome.status === invoked.completed) this.values.collect(item, goal, result, handedBody, outcome);
  }

  private async keep(item: ProgressItem, goal: PlanStep, result: StepResult): Promise<void> {
    if (this.disk === undefined) return;
    const { continuation: _continuation, ...kept } = result;
    await this.disk.progress(this.run.id, { event: disk.events.settled, ...progressPlace(this.run, item, goal.key), result: kept });
  }
}
