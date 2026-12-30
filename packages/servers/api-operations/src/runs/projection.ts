import { runReadMembers, runRequestMembers } from "../protocol/runs.js";
import type { RunView, RunItemView } from "./state.js";
import { executionConfig, interleave, type JsonObject, type JsonValue } from "@spotultra/server-core";
import { roles, type PlanStep } from "../planning/execution-contract.js";
import { appliesToItem, heldList, listKeys, readOnly, readsSet, repeatedSteps, unreachedRead } from "./run-facts.js";
import { itemOutcomes } from "./progress.js";
import { runsConfig } from "./config.js";

const { codes, limits, members, texts } = runsConfig;
const argumentNames = executionConfig.arguments;
const invoked = executionConfig.invoke.statuses;
const sections = members.sections;
const keys = members.table_keys;

interface RepeatedReads {
  readonly per: ReadonlyMap<RunItemView, JsonObject>;
  readonly rows?: readonly RunItemView[];
  readonly result?: JsonObject;
}

function nothingRead(run: RunView, steps: readonly PlanStep[], item: RunItemView): boolean {
  const read = steps.filter((step) => appliesToItem(step, item)).map((step) => item.steps.get(step.key));
  if (read.length === 0 || read.length !== item.steps.size) return false;
  return read.every((held) => held !== undefined && held.outcome === invoked.completed && held.note === undefined && held.error === undefined && held.returned === undefined && held.handle_tokens === undefined)
    && steps.filter((step) => appliesToItem(step, item)).flatMap(listKeys).every((key) => { const list = heldList(run, item, key); return list?.returned === true && list.complete && list.records.length === 0; });
}

interface ShownItems {
  readonly rows: readonly RunItemView[];
  readonly empty: readonly RunItemView[];
}

function shownItems(run: RunView, steps: readonly PlanStep[]): ShownItems {
  const items = run.items ?? [];
  const reached = items.filter((item) => !unreachedRead(run, item));
  const empty = new Set(steps.length === 0 || run.recordRun !== undefined || !readOnly(run) ? [] : reached.filter((item) => nothingRead(run, steps, item)));
  return { rows: reached.filter((item) => !empty.has(item)).slice(0, limits.max_names), empty: [...empty] };
}

function unasked(run: RunView, steps: readonly PlanStep[]): readonly string[] {
  return [...new Set((run.items ?? []).flatMap((item) => steps.flatMap((step) => Object.entries(item.steps.get(step.key)?.lists ?? {}).filter(([, list]) => !list.asked).map(([ref]) => ref))))];
}

function stepSummary(summaries: ReadonlyMap<string, JsonObject>, step: PlanStep | undefined): JsonObject | undefined {
  const found = (step === undefined ? [] : listKeys(step)).map((key) => summaries.get(key)).filter((entry) => entry !== undefined);
  return found.length > 1 ? { [sections.lists]: found } : found[0];
}

function readFacts(steps: readonly PlanStep[], item: RunItemView, reads: readonly JsonObject[]): JsonObject {
  const named = reads.map(({ step, ...facts }) => [String(step), facts] as const);
  if (steps.filter((step) => appliesToItem(step, item)).flatMap(listKeys).length === 1) return named[0]![1];
  const members = [...new Set(named.flatMap(([, facts]) => Object.keys(facts)))];
  return Object.fromEntries(members.map((member) => [member, Object.fromEntries(named.flatMap(([step, facts]) => facts[member] === undefined ? [] : [[step, facts[member]!]]))]));
}

function repeatedReads(run: RunView): RepeatedReads {
  const read = new Map<RunItemView, JsonObject[]>();
  const summaries = new Map<string, JsonObject>();
  const steps = repeatedSteps(run);
  const { rows, empty } = shownItems(run, steps);
  const row = new Set(rows);
  for (const key of steps.flatMap(listKeys)) {
    const asked = run.projection[argumentNames.max_items];
    const limit = typeof asked === "number" ? asked : limits.read_default_limit;
    let listed = 0;
    let total = 0;
    let parents = 0;
    for (const item of run.items ?? []) {
      const held = heldList(run, item, key);
      if (held === undefined) continue;
      const shown = row.has(item) ? held.records.slice(0, Math.max(limit - listed, 0)) : [];
      listed += shown.length;
      total += held.records.length;
      parents += 1;
      const whole = held.records_read === undefined ? {} : { [sections.records_read]: held.records_read };
      if (row.has(item)) read.set(item, [...read.get(item) ?? [], { step: key, [sections.total]: held.returned ? held.records.length : null, ...whole, ...(!held.complete ? { [sections.list_complete]: false } : {}), [sections.records]: shown as JsonValue, ...(shown.length < held.records.length ? { [sections.records_listed]: shown.length } : {}) }]);
    }
    summaries.set(key, { [keys.step]: key, [sections.total]: total, [sections.read_for]: parents, [sections.records_listed]: listed, ...(listed < total ? { [sections.rest]: interleave(texts.repeated_rest, [String(listed), String(total), run.id, key, String(listed)]) } : {}) });
  }
  const result = run.plan.sets ? { [sections.steps]: run.plan.steps.filter((step) => step.role === roles.goal && step.repeat).map((step) => ({
    [keys.step]: step.key, [sections.operation]: step.operation, [sections.set]: step.repeat!, [sections.selected]: run.selections.get(step.repeat!)?.records.length ?? 0,
    ...stepSummary(summaries, step), ...(listKeys(step).length > 1 ? {} : { [runRequestMembers.modes.read]: { [runReadMembers.step]: listKeys(step)[0]! } }),
  })) } : stepSummary(summaries, steps.at(-1));
  const others = unasked(run, steps);
  const per = new Map([...read].map(([item, reads]) => [item, readFacts(steps, item, reads)] as const));
  return { per, rows, ...(result === undefined ? {} : { result: { ...result, ...(empty.length ? { [sections.without_records]: empty.map((item) => item.name) } : {}), ...(others.length ? { [sections.other_lists]: [...others] } : {}) } }) };
}

export function multiStepGoal(run: RunView): boolean {
  const items = run.items ?? [];
  return items.length === 1 && run.plan.set === undefined && Object.keys(itemOutcomes(run, items[0]!)).length > 1;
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
  const nothing = readOnly(run) && run.status === codes.statuses.completed && run.plan.set !== undefined && (run.items ?? []).length === 0 ? { [sections.total]: 0, [sections.read_for]: 0, [sections.records_listed]: 0 } : undefined;
  const alone = run.plan.sets ? undefined : singleResult(run);
  const result = run.plan.sets ? repeated.result : readsSet(run) ? repeated.result ?? alone?.result ?? nothing : alone?.result ?? repeated.result;
  return { questions: run.questions.length > 0, repeated, ...(result === undefined ? {} : { result }), ...(alone !== undefined && result === alone.result ? { single: alone.step } : {}) };
}
