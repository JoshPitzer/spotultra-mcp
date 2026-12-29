import { bindings, type PlanStep } from "../planning/execution-contract.js";
import { KEYS, executionConfig, interleave, isReturnedAddress, readPath, returnedValue, addressParts, shared, type InvocationOutcome, type InvocationStatus, type JobState, type Sleep } from "@spotultra/server-core";
import type { TrackedReadsCapability, RunProgressState, ProgressItem } from "./state.js";
import { planStep, resultItem } from "./run-facts.js";
import { executionHeld } from "./execution-facts.js";
import { runsConfig } from "./config.js";
import type { StepResult } from "./types.js";
import { RunStop } from "./run-errors.js";
import { assemble, type MemberValue } from "./values.js";
import type { RunInputs } from "./execution-inputs.js";
import type { RunCatalog } from "./execution-catalog.js";
import type { RunTransport } from "./execution-transport.js";
import type { RunTokens } from "./tokens.js";

const { codes, limits, members, texts } = runsConfig;
const { addresses } = shared;
const invoked = executionConfig.invoke.statuses;
const stops = codes.stop_reasons;
const errorMembers = members.error;

export class RunTrackedReads {
  constructor(private readonly run: TrackedReadsCapability, private readonly progress: Pick<RunProgressState, "item">, private readonly inputs: Pick<RunInputs, "memberValues">, private readonly catalog: Pick<RunCatalog, "slots">, private readonly transport: Pick<RunTransport, "read">, private readonly tokens: Pick<RunTokens, "headerValue">, private readonly sleep: Sleep, private readonly signal: AbortSignal) {}

  tracked(goal: PlanStep): boolean {
    return this.run.plan.inputs.some((input) => input.step === goal.key && input.binding?.kind === bindings.hand_over && input.binding.state !== undefined);
  }

  trackedBy(producer: PlanStep): PlanStep | undefined {
    const consumer = this.run.plan.inputs.find((input) => input.binding?.kind === bindings.hand_over && input.binding.step === producer.key && input.binding.state !== undefined);
    return consumer === undefined ? undefined : planStep(this.run, consumer.step);
  }

  async read(goal: PlanStep, item: ProgressItem, values: Record<string, unknown>): Promise<InvocationOutcome> {
    return await this.settled(goal, item, values) ?? this.transport.read(goal.operation, values, true);
  }

  async unfinished(goal: PlanStep, item: ProgressItem, values: Record<string, unknown>): Promise<InvocationOutcome | undefined> {
    const settled = await this.settled(goal, item, values);
    return settled?.status === invoked.completed ? undefined : settled;
  }

  private async settled(goal: PlanStep, item: ProgressItem, values: Record<string, unknown>): Promise<InvocationOutcome | undefined> {
    const tracking = this.run.plan.inputs.find((input) => input.step === goal.key && input.binding?.kind === bindings.hand_over && input.binding.state !== undefined && executionHeld(this.run, item, input.binding.step)?.outcome === invoked.accepted);
    const state = tracking?.binding?.kind === bindings.hand_over ? tracking.binding.state : undefined;
    if (tracking === undefined || state === undefined || tracking.binding?.kind !== bindings.hand_over) return undefined;
    const producer = tracking.binding.step;
    const poll = state[KEYS.operation] === goal.operation ? values : await this.stateValues(state, producer, item);
    for (;;) {
      const outcome = await this.transport.read(state[KEYS.operation], poll, state[KEYS.operation] === goal.operation);
      if (outcome.status !== invoked.completed) return outcome;
      const value = readPath(outcome.body, addressParts(state[KEYS.member]).path.split(addresses.member_separator));
      if (state[KEYS.succeeded].some((entry) => entry === value)) {
        const result = this.produced(producer, item);
        if (result !== undefined) result.outcome = invoked.completed;
        return state[KEYS.operation] === goal.operation ? outcome : undefined;
      }
      if (state[KEYS.failed].some((entry) => entry === value)) return { status: invoked.failed as InvocationStatus, sent: true, error: { [errorMembers.detail]: interleave(texts.state_failed, [JSON.stringify(value)]) } };
      if (!state[KEYS.pending].some((entry) => entry === value)) throw new RunStop(stops.state_undetermined, interleave(texts.state_undetermined, [JSON.stringify(value)]));
      await this.sleep(limits.state_poll_delay_ms, this.signal);
    }
  }

  private produced(producer: string, item: ProgressItem): StepResult | undefined {
    const producerItem = resultItem(this.run, item, producer);
    return producerItem === undefined ? undefined : this.progress.item(producerItem).steps.get(producer);
  }

  private async stateValues(state: JobState, producer: string, item: ProgressItem): Promise<Record<string, unknown>> {
    const result = this.produced(producer, item);
    const sent = this.inputs.memberValues(producer, resultItem(this.run, item, producer));
    const entries: MemberValue[] = [];
    for (const binding of state[KEYS.context]) {
      const from = binding[KEYS.from_producer];
      const value = isReturnedAddress(from) ? returnedValue(result?.body, from, (name) => this.tokens.headerValue(result, name, binding[KEYS.input])) : sent.find((entry) => entry.member === from)?.value;
      if (value === undefined || value === null) throw new RunStop(stops.state_inputs_unbound, interleave(texts.state_inputs_unbound, [producer, state[KEYS.operation]]));
      entries.push({ member: binding[KEYS.input], value });
    }
    return assemble(entries, await this.catalog.slots(state[KEYS.operation]));
  }
}
