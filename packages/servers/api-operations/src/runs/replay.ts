import { executionConfig } from "@spotultra/server-core";
import { runsConfig } from "./config.js";
import type { ProgressLine } from "./persistence-contracts.js";
import type { StepResult } from "./types.js";

const { disk } = runsConfig;

export interface Replayed {
  readonly results: ReadonlyMap<string, ProgressLine>;
  readonly unsettled: readonly ProgressLine[];
  readonly uncertain: boolean;
  readonly sent: boolean;
}

export function replayKey(once: boolean, item: number, step: string): string {
  return JSON.stringify([once, item, step]);
}

export function lineKey(line: ProgressLine): string {
  return replayKey(line.once === true, line.item, line.step);
}

export function replay(lines: readonly ProgressLine[]): Replayed {
  const results = new Map<string, ProgressLine>();
  const sending = new Map<string, ProgressLine>();
  let sent = false;
  for (const line of lines) {
    const key = lineKey(line);
    if (line.event === disk.events.sending) {
      sending.set(key, line);
      sent = true;
    } else if (line.event === disk.events.settled && line.result !== undefined) {
      results.set(key, line);
      sending.delete(key);
    }
  }
  const uncertain = [...results.values()].some((line) => line.result?.outcome === executionConfig.invoke.statuses.uncertain);
  return { results, unsettled: [...sending.values()], uncertain, sent };
}

export function settledResult(line: ProgressLine): StepResult {
  return { ...line.result! };
}
