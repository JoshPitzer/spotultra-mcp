import type { RunView, RunItemView, RunCapability } from "./state.js";
import { executionConfig, type JsonObject } from "@spotultra/server-core";
import { roles } from "../planning/execution-contract.js";
import { runsConfig } from "./config.js";
import { appliesToItem, runsOnce } from "./run-facts.js";
import type { RecordProgressSnapshot, RecordProgressTracker } from "./types.js";

const { codes, limits } = runsConfig;
const statuses = codes.statuses;
const stepOutcomes = codes.outcomes;
const invoked = executionConfig.invoke.statuses;
const ending: readonly string[] = [invoked.accepted];

export function outcomeOf(run: Pick<RunView, "status" | "in_flight">, item: RunItemView | undefined, step: string): string {
  if (item !== undefined && run.in_flight?.item === item && run.in_flight.step === step) return invoked.in_progress;
  const result = item?.steps.get(step);
  const waiting = run.status === statuses.needs_confirmation;
  if (result !== undefined && (result.outcome !== stepOutcomes.awaiting_confirmation || waiting)) return result.outcome;
  return run.status === statuses.stopped || run.status === statuses.failed ? stepOutcomes.not_sent : waiting ? stepOutcomes.awaiting_confirmation : limits.not_started_outcome;
}

export function itemOutcomes(run: Pick<RunView, "plan" | "status" | "in_flight">, item: RunItemView): JsonObject {
  const outcomes: JsonObject = {};
  for (const step of run.plan.steps) {
    if (step.role !== roles.goal || runsOnce(run, step.key) || !appliesToItem(step, item)) continue;
    outcomes[step.key] = outcomeOf(run, item, step.key);
  }
  return outcomes;
}

export function settled(state: string): boolean {
  return state === invoked.completed || ending.includes(state);
}

export function recordState(outcomes: JsonObject): string {
  const all = Object.values(outcomes).map(String);
  return all.find((outcome) => !settled(outcome)) ?? all.find((outcome) => outcome !== invoked.completed) ?? invoked.completed;
}

function countBy(counts: Record<string, number>, outcome: string, change: number): void {
  const next = (counts[outcome] ?? 0) + change;
  if (next === 0) delete counts[outcome];
  else counts[outcome] = next;
}

interface ProgressState {
  readonly basis: string;
  flight?: RunItemView;
  readonly counts: Record<string, number>;
  readonly targets: Record<string, number>;
  readonly steps: Record<string, Record<string, number>>;
  readonly previous: Map<RunItemView, { state: string; outcomes: JsonObject }>;
  readonly unfinished: Set<RunItemView>;
}

export class RecordProgress implements RecordProgressTracker {
  private readonly changedItems = new Set<RunItemView>();
  private current?: ProgressState;

  changed(item: RunItemView): void {
    this.changedItems.add(item);
  }

  update(run: Pick<RunView, "plan" | "status" | "in_flight" | "once">, items: readonly RunItemView[]): void {
    const basis = run.status;
    const held = this.current;
    const current: ProgressState = held !== undefined && held.basis === basis ? held : {
      basis, counts: {}, targets: {}, steps: {}, previous: new Map(), unfinished: new Set(),
    };
    const changed = new Set(current === held ? this.changedItems : items);
    const flight = run.in_flight !== undefined && run.in_flight.item !== run.once ? run.in_flight.item : undefined;
    if (current.flight !== undefined) changed.add(current.flight);
    if (flight !== undefined) changed.add(flight);
    if (flight === undefined) delete current.flight;
    else current.flight = flight;
    for (const item of changed) {
      const outcomes = itemOutcomes(run, item);
      const state = recordState(outcomes);
      const before = current.previous.get(item);
      const size = item.batch?.records.length ?? 1;
      if (before?.state !== state) {
        if (before !== undefined) {
          countBy(current.counts, before.state, -1);
          countBy(current.targets, before.state, -size);
        }
        countBy(current.counts, state, 1);
        countBy(current.targets, state, size);
      }
      for (const [step, outcome] of Object.entries(outcomes)) {
        const previous = before?.outcomes[step];
        if (previous === outcome) continue;
        const counts = current.steps[step] ??= {};
        if (previous !== undefined) countBy(counts, String(previous), -1);
        countBy(counts, String(outcome), 1);
      }
      if (settled(state)) current.unfinished.delete(item);
      else current.unfinished.add(item);
      current.previous.set(item, { state, outcomes });
    }
    this.current = current;
    this.changedItems.clear();
  }

  snapshot(limit: number): RecordProgressSnapshot {
    const current = this.current;
    const unfinished: RunItemView[] = [];
    for (const item of current?.unfinished ?? []) {
      if (unfinished.length >= limit) break;
      unfinished.push(item);
    }
    return {
      counts: {
        records: { ...current?.counts },
        steps: Object.fromEntries(Object.entries(current?.steps ?? {}).map(([step, counts]) => [step, { ...counts }])),
        targets: { ...current?.targets },
      },
      unfinishedCount: current?.unfinished.size ?? 0,
      unfinished,
    };
  }
}

export function updateRecordProgress(run: RunCapability<"plan" | "status" | "in_flight" | "once" | "discarded" | "confirmation" | "sent" | "items", "recordRun">): void {
  if (run.recordRun === undefined || run.discarded !== undefined || run.confirmation !== undefined && !run.sent) return;
  const items = run.items ?? [];
  if (items.length > 1 || run.plan.set !== undefined) run.recordRun.progress.update(run, items);
}
