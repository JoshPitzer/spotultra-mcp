import type { StagePreparationPort } from "./review-contracts.js";
import type { TransportCapability } from "./state.js";
import { RunStop } from "./run-errors.js";
import { catalogConfig, executionConfig, interleave, type ComposedInvocation, type InvocationContext, type InvocationOutcome, type JsonObject, type LocalFile } from "@spotultra/server-core";
import { runsConfig } from "./config.js";
import { splitFiles } from "./values.js";
import type { RunnerDependencies } from "./runner-types.js";
import { executionInterrupted, executionWorkBudget, executionUnsigned, executionSignInPause } from "./execution-interruption.js";
import { executionViolationsSay } from "./execution-failures.js";

const { codes, limits, texts } = runsConfig;
const stops = codes.stop_reasons;
const phases = codes.phases;
const effects = catalogConfig.effects;

export class RunTransport {
  constructor(private readonly deps: Pick<RunnerDependencies, "corpus" | "invoker">, private readonly run: TransportCapability, private readonly review: StagePreparationPort, private readonly context: InvocationContext, private readonly signal: AbortSignal) {}

  async compose(operation: string, values: Readonly<Record<string, unknown>>, record = "", reviewKey?: string, expectedFile?: LocalFile): Promise<ComposedInvocation> {
    const entry = this.deps.corpus.operation(operation)!;
    const stage = reviewKey === undefined ? undefined : this.run.fileRun ?? this.run.recordRun;
    const withinBudget = (): boolean => !this.signal.aborted;
    const current = stage?.preparing;
    if (stage !== undefined) {
      executionWorkBudget(this.signal);
      if (current?.key !== reviewKey) this.review.preparing(stage, reviewKey!);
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
      throw executionInterrupted(this.signal);
    }
    if (stage !== undefined) this.review.prepared(stage);
    if ("error" in attempt) throw new RunStop(stops.compose_refused, interleave(texts.compose_refused, [operation, record.length ? interleave(texts.compose_for_record, [record]) : "", executionViolationsSay(attempt.error)]), undefined, undefined, { operation, ...(record.length ? { record } : {}), error: attempt.error as JsonObject });
    return attempt.composed;
  }

  async read(operation: string, values: Readonly<Record<string, unknown>>, project: boolean): Promise<InvocationOutcome> {
    const composed = await this.compose(operation, values);
    let held = false;
    let rereads = 0;
    try {
      for (;;) {
        const outcome = await this.deps.invoker.send(composed, this.context, this.signal, { read_limits: limits.read_limits, ...(project ? { project: this.run.projection } : {}) });
        if (executionUnsigned(outcome)) throw executionSignInPause(outcome);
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
}
