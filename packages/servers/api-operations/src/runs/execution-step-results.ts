import { bindings, fileFills, type PlanStep } from "../planning/execution-contract.js";
import { catalogConfig, executionConfig, interleave, shared, type InvocationOutcome } from "@spotultra/server-core";
import type { ProgressItem, StepResultsCapability } from "./state.js";
import { runsConfig } from "./config.js";
import { progressPlace } from "./run-facts.js";
import type { Returned } from "./types.js";
import type { AcceptedReads } from "./runner-types.js";
import type { RunDisk } from "./persistence-contracts.js";
import { handable, type RunTokens } from "./tokens.js";

const { disk, texts } = runsConfig;
const invoked = executionConfig.invoke.statuses;
const headerNames = shared.http.headers;

export enum TraversalOutcome { Continue, Break, Stall, Return }
export type PassOverStep = (item: ProgressItem, goal: PlanStep, outcome: InvocationOutcome) => boolean;
export type PassGoneParent = (item: ProgressItem, goal: PlanStep, outcome: InvocationOutcome) => boolean;

export class RunStepResults {
  constructor(private readonly run: StepResultsCapability, private readonly disk: Pick<RunDisk, "progress"> | undefined, private readonly acceptedReads: AcceptedReads, private readonly tokens: Pick<RunTokens, "written" | "handleTokens" | "extract">) {}

  async settle(item: ProgressItem, goal: PlanStep): Promise<void> {
    await this.tokens.written();
    const result = item.steps.get(goal.key);
    if (this.disk === undefined || result === undefined) return;
    const { continuation: _continuation, ...kept } = result;
    await this.disk.progress(this.run.id, { event: disk.events.settled, ...progressPlace(this.run, item, goal.key), result: kept });
  }

  record(item: ProgressItem, goal: PlanStep, outcome: InvocationOutcome, handedBody: unknown = outcome.body): void {
    const reader = outcome.status === invoked.accepted ? this.acceptedReads.readOnPath(goal.operation) : undefined;
    const location = outcome.headers?.[headerNames.location];
    const located = outcome.status === invoked.accepted && location !== undefined ? this.acceptedReads.readAt(location) : undefined;
    const acted = outcome.status === invoked.accepted && located === undefined && reader === undefined ? this.acceptedReads.readOfRecord(goal.operation) : undefined;
    const reads = located !== undefined ? interleave(texts.accepted_read_at, [located.operation.id, located.operation.name, Object.entries(located.values).map(([name, value]) => interleave(texts.accepted_read_value, [name, value])).join(texts.list_separator)]) : reader !== undefined ? interleave(texts.accepted_read_from, [reader.id, reader.name]) : acted === undefined ? "" : interleave(texts.accepted_read_record, [acted.id, acted.name]);
    const refused = goal.effect === catalogConfig.effects.write && outcome.status === invoked.failed && outcome.error !== undefined;
    const note = refused ? executionConfig.invoke.refused_write_message : outcome.status === invoked.uncertain ? texts.uncertain : outcome.status === invoked.accepted ? outcome.ended === true ? texts.accepted_ended : texts.accepted + reads : undefined;
    const carried = this.run.plan.proposed.some((entry) => entry.content !== undefined && entry.step === goal.key);
    item.steps.set(goal.key, {
      outcome: outcome.status,
      ...(outcome.http_status === undefined ? {} : { http_status: outcome.http_status }),
      ...(outcome.body === undefined ? {} : { body: outcome.body }),
      ...(outcome.headers === undefined ? {} : { headers: outcome.headers }),
      ...(outcome.located === undefined ? {} : { located: outcome.located }),
      ...(outcome.result === undefined || carried ? {} : { result: outcome.result }),
      ...(outcome.error === undefined ? {} : { error: outcome.error }),
      ...(outcome.continuation === undefined ? {} : { continuation: outcome.continuation }),
      ...(note === undefined ? {} : { note }),
    });
    if (outcome.status === invoked.accepted) this.tokens.handleTokens(item, goal);
    if (outcome.status === invoked.completed) this.returned(item, goal, handedBody);
  }

  private returned(item: ProgressItem, goal: PlanStep, body: unknown): void {
    const result = item.steps.get(goal.key);
    if (result === undefined) return;
    const values: Returned[] = [];
    for (const input of this.run.plan.inputs) {
      const handed = input.binding?.kind === bindings.hand_over ? [input.binding] : fileFills(input.binding);
      for (const entry of handed) {
        if (entry.step !== goal.key) continue;
        try {
          const value = this.tokens.extract(input, goal.key, entry.returns, { ...result, body });
          if (handable(value)) values.push({ ref: input.ref, ...("text" in entry ? { text: entry.text } : {}), value });
        } catch { continue; }
      }
    }
    if (values.length) result.returned = values;
  }
}
