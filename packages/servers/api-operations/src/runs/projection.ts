import type { RunView, RunItemView } from "./state.js";
import { executionConfig, interleave, isObject, type JsonObject, type JsonValue } from "@spotultra/server-core";
import { roles, type PlanStep } from "../planning/execution-contract.js";
import { appliesToItem, readOnly, readsSet, repeatedSteps, unreachedRead } from "./run-facts.js";
import { itemOutcomes } from "./progress.js";
import { runsConfig } from "./config.js";

const { codes, limits, members, texts } = runsConfig;
const argumentNames = executionConfig.arguments;
const invoked = executionConfig.invoke.statuses;
const sections = members.sections;

interface RepeatedReads {
  readonly per: ReadonlyMap<RunItemView, JsonObject>;
  readonly rows?: readonly RunItemView[];
  readonly result?: JsonObject;
}

function nothingRead(steps: readonly PlanStep[], item: RunItemView): boolean {
  const read = steps.filter((step) => appliesToItem(step, item)).map((step) => item.steps.get(step.key));
  if (read.length === 0 || read.length !== item.steps.size) return false;
  return read.every((held) => held !== undefined && held.outcome === invoked.completed && held.records?.length === 0 && held.list_complete !== false && held.note === undefined && held.error === undefined && held.returned === undefined && held.handle_tokens === undefined);
}

function shownItems(run: RunView, steps: readonly PlanStep[]): readonly RunItemView[] {
  const items = run.items ?? [];
  const reached = items.filter((item) => !unreachedRead(run, item));
  const told = steps.length === 0 || run.recordRun !== undefined || !readOnly(run) ? reached : reached.filter((item) => !nothingRead(steps, item));
  return told.slice(0, limits.max_names);
}

function readFacts(steps: readonly PlanStep[], item: RunItemView, reads: readonly JsonObject[]): JsonObject {
  const named = reads.map(({ step, ...facts }) => [String(step), facts] as const);
  if (steps.filter((step) => appliesToItem(step, item)).length === 1) return named[0]![1];
  const members = [...new Set(named.flatMap(([, facts]) => Object.keys(facts)))];
  return Object.fromEntries(members.map((member) => [member, Object.fromEntries(named.flatMap(([step, facts]) => facts[member] === undefined ? [] : [[step, facts[member]!]]))]));
}

function repeatedReads(run: RunView): RepeatedReads {
  const read = new Map<RunItemView, JsonObject[]>();
  const summaries = new Map<string, JsonObject>();
  const steps = repeatedSteps(run);
  const rows = shownItems(run, steps);
  const row = new Set(rows);
  for (const step of steps) {
    const asked = run.projection[argumentNames.max_items];
    const limit = typeof asked === "number" ? asked : limits.read_default_limit;
    let listed = 0;
    let total = 0;
    let parents = 0;
    for (const item of run.items ?? []) {
      const held = item.steps.get(step.key);
      if (held?.records === undefined) continue;
      const shown = row.has(item) ? held.records.slice(0, Math.max(limit - listed, 0)) : [];
      listed += shown.length;
      total += held.records.length;
      parents += 1;
      const whole = isObject(held.result) && typeof held.result.records_read === "number" ? { records_read: held.result.records_read } : {};
      if (row.has(item)) read.set(item, [...read.get(item) ?? [], { step: step.key, total: held.records.length, ...whole, ...(held.list_complete === false ? { [sections.list_complete]: false } : {}), [sections.records]: shown as JsonValue, ...(shown.length < held.records.length ? { records_listed: shown.length } : {}) }]);
    }
    summaries.set(step.key, { step: step.key, total, read_for: parents, records_listed: listed, ...(listed < total ? { rest: interleave(texts.repeated_rest, [String(listed), String(total), run.id, step.key, String(listed)]) } : {}) });
  }
  const result = run.plan.sets ? { steps: run.plan.steps.filter((step) => step.role === roles.goal && step.repeat).map((step) => ({
    step: step.key, operation: step.operation, set: step.repeat!, selected: run.selections.get(step.repeat!)?.records.length ?? 0,
    ...summaries.get(step.key), read: { step: step.key },
  })) } : [...summaries.values()].at(-1);
  const per = new Map([...read].map(([item, reads]) => [item, readFacts(steps, item, reads)] as const));
  return { per, rows, ...(result === undefined ? {} : { result }) };
}

export function multiStepGoal(run: RunView): boolean {
  const items = run.items ?? [];
  return items.length === 1 && run.plan.set === undefined && !run.plan.sets && Object.keys(itemOutcomes(run, items[0]!)).length > 1;
}

interface SingleResult {
  readonly step: string;
  readonly result: JsonObject;
}

function singleResult(run: RunView): SingleResult | undefined {
  const items = run.items ?? [];
  if (items.length !== 1 || multiStepGoal(run)) return undefined;
  const goals = run.plan.steps.filter((step) => step.role === roles.goal);
  const last = [...goals].reverse().find((step) => items[0]!.steps.get(step.key)?.result !== undefined);
  return last === undefined ? undefined : { step: last.key, result: items[0]!.steps.get(last.key)!.result as JsonObject };
}

export function runProjection(run: RunView): { questions: boolean; result?: JsonObject; single?: string; repeated: RepeatedReads } {
  const empty: RepeatedReads = { per: new Map<RunItemView, JsonObject>() };
  if (run.discarded !== undefined) return { questions: false, repeated: empty };
  const repeated = run.fileRun === undefined ? repeatedReads(run) : empty;
  const nothing = readOnly(run) && run.status === codes.statuses.completed && run.plan.set !== undefined && (run.items ?? []).length === 0 ? { total: 0, read_for: 0, records_listed: 0 } : undefined;
  const alone = run.plan.sets ? undefined : singleResult(run);
  const result = run.plan.sets ? repeated.result : readsSet(run) ? repeated.result ?? alone?.result ?? nothing : alone?.result ?? repeated.result ?? nothing;
  return { questions: run.questions.length > 0, repeated, ...(result === undefined ? {} : { result }), ...(alone !== undefined && result === alone.result ? { single: alone.step } : {}) };
}
