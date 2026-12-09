import { executionConfig, interleave, isObject, type JsonObject } from "@spotultra/server-core";
import { roles } from "../planning/index.js";
import { bytePage, json, pageBytes, repeatedSteps, unfinished, type Targets } from "./view-common.js";
import { itemOutcomes, recordState, settled } from "./progress.js";
import { runsConfig } from "./config.js";
import type { RecordRun, RunItem, RunState } from "./types.js";

const { limits, members, texts } = runsConfig;
const argumentNames = executionConfig.arguments;
const sections = members.sections;

interface RepeatedReads {
  readonly per: ReadonlyMap<RunItem, JsonObject[]>;
  readonly result?: JsonObject;
}

export function repeatedReads(run: RunState): RepeatedReads {
  const per = new Map<RunItem, JsonObject[]>();
  const summaries = new Map<string, JsonObject>();
  for (const step of repeatedSteps(run)) {
    const asked = run.projection[argumentNames.max_items];
    const limit = typeof asked === "number" ? asked : limits.read_default_limit;
    let listed = 0;
    let total = 0;
    let parents = 0;
    for (const item of run.items ?? []) {
      const held = item.steps.get(step.key);
      if (held?.records === undefined) continue;
      const shown = held.records.slice(0, Math.max(limit - listed, 0));
      listed += shown.length;
      total += held.records.length;
      parents += 1;
      const read = isObject(held.result) && typeof held.result.records_read === "number" ? { records_read: held.result.records_read } : {};
      if (run.recordRun === undefined || item.index < limits.max_names) per.set(item, [...per.get(item) ?? [], { step: step.key, total: held.records.length, ...read, ...(held.list_complete === undefined ? {} : { list_complete: held.list_complete }), [sections.records]: json(shown), ...(shown.length < held.records.length ? { records_listed: shown.length } : {}) }]);
    }
    summaries.set(step.key, { step: step.key, total, read_for: parents, records_listed: listed, ...(listed < total ? { rest: interleave(texts.repeated_rest, [String(listed), String(total), step.key, String(listed)]) } : {}) });
  }
  const result = run.plan.sets ? { steps: run.plan.steps.filter((step) => step.role === roles.goal && step.repeat).map((step) => ({
    step: step.key, operation: step.operation, set: step.repeat!, selected: run.selections.get(step.repeat!)?.records.length ?? 0,
    ...summaries.get(step.key), read: { step: step.key },
  })) } : [...summaries.values()].at(-1);
  return { per, ...(result === undefined ? {} : { result }) };
}

function tally(counts: Record<string, number>, outcome: string): void {
  counts[outcome] = (counts[outcome] ?? 0) + 1;
}

function recordProgressView(run: RunState, items: readonly RunItem[], targets: Targets, stage: RecordRun): JsonObject {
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

export function progress(run: RunState, items: readonly RunItem[], targets: Targets): JsonObject {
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
