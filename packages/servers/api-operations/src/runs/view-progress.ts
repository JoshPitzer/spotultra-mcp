import type { RunView, RunItemView, StateView } from "./state.js";
import type { JsonObject } from "@spotultra/server-core";
import { bytePage, pageBytes, unfinished, type Targets } from "./view-common.js";
import { itemOutcomes, recordState, settled } from "./progress.js";
import { runsConfig } from "./config.js";
import type { RecordRun } from "./types.js";

const { limits, members } = runsConfig;
const sections = members.sections;

function tally(counts: Record<string, number>, outcome: string): void {
  counts[outcome] = (counts[outcome] ?? 0) + 1;
}

function recordProgressView(run: RunView, items: readonly RunItemView[], targets: Targets, stage: StateView<RecordRun>): JsonObject {
  const current = stage.progress.snapshot(limits.max_names);
  const open = current.unfinished.map((item) => unfinished(run, item, targets)!);
  return {
    counts: {
      records: current.counts.records,
      steps: current.counts.steps,
      ...(items[0]?.batch === undefined ? {} : { targets: current.counts.targets }),
    },
    ...(current.unfinishedCount ? { not_completed_count: current.unfinishedCount, [sections.not_completed]: bytePage(open, pageBytes(run)) } : {}),
  };
}

export function progress(run: RunView, items: readonly RunItemView[], targets: Targets): JsonObject {
  if (run.confirmation !== undefined && !run.sent) return {};
  if (run.recordRun !== undefined) return recordProgressView(run, items, targets, run.recordRun);
  const records: Record<string, number> = {};
  const steps: Record<string, Record<string, number>> = {};
  const open: JsonObject[] = [];
  let openCount = 0;
  for (const item of items) {
    const outcomes = itemOutcomes(run, item);
    const state = recordState(outcomes);
    tally(records, state);
    for (const [step, outcome] of Object.entries(outcomes)) tally(steps[step] ??= {}, String(outcome));
    if (!settled(state)) {
      openCount += 1;
      if (open.length < limits.max_names) open.push(unfinished(run, item, targets)!);
    }
  }
  return { counts: { records, steps }, ...(openCount ? { not_completed_count: openCount, [sections.not_completed]: run.fileRun === undefined ? open : bytePage(open, pageBytes(run)) } : {}) };
}
