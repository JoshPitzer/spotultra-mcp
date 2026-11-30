import { evidenceMembers, fallbackEvidence } from "./condition-evidence.js";
import { filesIn } from "./file-evidence.js";
import { appliesToItem, selectionRefs, sourceRef, runsOnce } from "./run-facts.js";
import { ApiOperationsError, KEYS, catalogConfig, compareModes, executionConfig, interleave, isArrayMember, isObject, shortMember, type JsonObject, type JsonValue } from "@spotultra/server-core";
import { bindings, conditionForms, excludesValues, fragmentSays, roles, testReadings, type TestReading, type PlanStep, type SetCondition } from "../planning/index.js";
import { planningConfig } from "../planning/config.js";
import { listScopes } from "./codes.js";
import { runsConfig } from "./config.js";
import { convertedSays, excludedSays, goneSays, kinComplete, memberValue, memberValues, recordNaming, shownRecords, unreadableSays } from "./match.js";
import type { ListRead, PendingWrite, RecordRun, ReviewedWrite, RunItem, RunState, Selection } from "./types.js";

const { codes, errors, limits, members, texts } = runsConfig;
const statuses = codes.statuses;
const stepOutcomes = codes.outcomes;
const phases = codes.phases;
const invoked = executionConfig.invoke.statuses;
const effects = catalogConfig.effects;
const argumentNames = executionConfig.arguments;
const ending: readonly string[] = [invoked.accepted];
const sections = members.sections;
const readNames = planningConfig.arguments.read;
const reasonMembers: readonly string[] = [members.error.code, members.error.error_code, members.error.error_message, members.error.detail];

function json(value: unknown): JsonValue {
  return value as JsonValue;
}

function capped<T>(values: readonly T[]): T[] {
  return values.slice(0, limits.max_names);
}

function page(read: JsonObject): { offset: number; limit: number } {
  const offset = Number.isSafeInteger(read[readNames.offset]) && (read[readNames.offset] as number) >= 0 ? read[readNames.offset] as number : 0;
  const requested = Number.isSafeInteger(read[readNames.limit]) && (read[readNames.limit] as number) > 0 ? read[readNames.limit] as number : limits.read_default_limit;
  return { offset, limit: Math.min(requested, limits.read_max_limit) };
}

type Targets = ReadonlyMap<unknown, JsonObject>;
const recordTargets = new WeakMap<RecordRun, Targets>();
const unnamedSummaries = new WeakMap<Selection, JsonObject>();

interface RecordProgress {
  readonly basis: string;
  flight?: RunItem;
  readonly counts: Record<string, number>;
  readonly targets: Record<string, number>;
  readonly steps: Record<string, Record<string, number>>;
  readonly previous: Map<RunItem, { state: string; outcomes: JsonObject }>;
  readonly unfinished: Set<RunItem>;
}

const recordProgress = new WeakMap<RecordRun, RecordProgress>();

function cutTargets(total: number): JsonObject {
  return total > limits.max_names ? { targets_listed: limits.max_names } : {};
}

function cutNames(total: number): JsonObject {
  return total > limits.max_names ? { names_listed: limits.max_names } : {};
}

function usedMembers(run: RunState, step: PlanStep): readonly string[] {
  const binding = run.plan.inputs.find((input) => input.ref === (step.serves ?? step.key))?.binding;
  if (binding?.kind === bindings.select) return Object.keys(binding.match ?? {});
  if (binding?.kind === bindings.each) return [...new Set(binding.elements.flatMap((element) => Object.keys(element.match ?? {})))];
  return binding?.kind === bindings.set ? evidenceMembers(binding.where) : [];
}

function readOnly(run: RunState): boolean {
  return !run.plan.steps.some((step) => step.role === roles.goal && step.effect === effects.write);
}

function worded(run: RunState, text: string): string {
  if (!readOnly(run)) return text;
  let said = text;
  for (const pair of texts.read_wording) said = said.split(pair.of_a_write).join(pair.of_a_read);
  return said;
}

function unnamedNames(run: RunState, step: PlanStep, selection: Selection): JsonObject {
  const source = step.source ?? step.own?.source;
  if (source === undefined) return {};
  const held = run.recordRun === undefined ? undefined : unnamedSummaries.get(selection);
  if (held !== undefined) return held;
  const used = step.own === undefined ? usedMembers(run, step) : evidenceMembers(step.own.where);
  const unnamed = selection.records.flatMap((record, index) => {
    const naming = recordNaming(record, source, used);
    return naming.unnamed ? [{ name: selection.names[index] ?? naming.name, named_by: shortMember(source[KEYS.records], naming.member) }] : [];
  });
  const summary: JsonObject = unnamed.length ? { no_name_count: unnamed.length, no_name: capped(unnamed), no_name_says: interleave(texts.unnamed_names, [String(unnamed.length), String(selection.records.length)]) } : {};
  if (run.recordRun !== undefined) unnamedSummaries.set(selection, summary);
  return summary;
}

export function targetsOf(run: RunState, step: PlanStep | undefined, selection: Selection | undefined): Map<unknown, JsonObject> {
  const targets = new Map<unknown, JsonObject>();
  const source = step?.source;
  if (step === undefined || source === undefined || selection === undefined) return targets;
  const used = usedMembers(run, step);
  const shown = shownRecords(step.list, source, selection.records, selection.names, used);
  selection.records.forEach((record, index) => {
    const name = selection.names[index] ?? "";
    const { show, naming } = shown[index]!;
    const binding = run.plan.inputs.find((input) => input.binding?.kind === bindings.set && input.binding.step === step.key)?.binding;
    const fallback = fallbackEvidence(record, source[KEYS.records], binding?.kind === bindings.set ? binding.where : []);
    targets.set(record, {
      name, id: json(selection.identities[index] ?? null),
      ...(fallback.length ? { coalesce: fallback } : {}),
      ...(Object.keys(show).length ? { show } : {}),
      ...(naming.unnamed ? { no_name: true, named_by: shortMember(source[KEYS.records], naming.member) } : {}),
      ...(record !== null && typeof record === "object" && run.matched.has(record) ? { matched_in: run.matched.get(record)!.map((entry) => ({ ...entry, records: [...entry.records] })) } : {}),
    });
  });
  return targets;
}

function setTargets(run: RunState): Targets {
  const set = run.plan.set;
  if (set === undefined) return new Map();
  const held = run.recordRun === undefined ? undefined : recordTargets.get(run.recordRun);
  if (held !== undefined) return held;
  const targets = new Map<unknown, JsonObject>();
  for (const ref of selectionRefs(run)) {
    for (const [record, facts] of targetsOf(run, run.plan.steps.find((step) => step.key === sourceRef(run, ref)), run.selections.get(ref))) targets.set(record, facts);
  }
  if (run.recordRun !== undefined) recordTargets.set(run.recordRun, targets);
  return targets;
}

function itemTarget(targets: Targets, item: RunItem): JsonObject {
  const target = item.record === undefined ? undefined : targets.get(item.record);
  if (target === undefined) return {};
  const { name: _name, ...facts } = target;
  return facts;
}

function origin(run: RunState, record: unknown): string | undefined {
  return record !== null && typeof record === "object" ? run.origins.get(record)?.operation : undefined;
}

function kinView(run: RunState, read: ListRead | undefined, selection?: Selection): JsonObject {
  const verification = selection?.unverified?.length ? { unverified: json(selection.unverified), unverified_reason: texts.unverified_conditions } : {};
  const uncertainty = selection?.undecided === undefined ? {} : { undecided: selection.undecided.length, undecided_names: capped(selection.undecided) };
  if (read?.in_kind === undefined) return { ...verification, ...uncertainty };
  const only = (selection?.records ?? []).map((record, index) => origin(run, record) === undefined ? undefined : selection!.names[index] ?? "").filter((name): name is string => name !== undefined);
  const reports = run.recordRun === undefined ? read.in_kind : bytePage(capped(read.in_kind), pageBytes(run));
  return {
    ...verification, in_kind: json(reports), in_kind_complete: kinComplete(read),
    ...(reports.length < read.in_kind.length ? { in_kind_reports: read.in_kind.length } : {}),
    ...(selection === undefined ? {} : { selected_in_kind_only: only.length, ...(only.length ? { in_kind_only_names: capped(only) } : {}) }),
    ...uncertainty,
  };
}

function readFacts(read: ListRead): JsonObject {
  return {
    pages_read: read.pages,
    ...(read.duplicates === undefined ? {} : { duplicates_dropped: read.duplicates }),
    ...(read.stop === undefined ? {} : { list_stop: json(read.stop) }),
  };
}

function outsideView(selection: Selection | undefined): JsonObject {
  return selection?.outside_list === undefined ? {} : { outside_list: json(selection.outside_list) };
}

function acceptedOutside(run: RunState): JsonObject {
  const accepted = [...run.selections.entries()].flatMap(([step, selection]) => (selection.outside_list ?? []).map((entry) => ({ step, ...entry })));
  if (run.recordRun === undefined) return accepted.length ? { accepted_outside_list: json(accepted) } : {};
  const shown = bytePage(capped(accepted), pageBytes(run));
  return shown.length ? { accepted_outside_list: json(shown), ...(shown.length < accepted.length ? { accepted_outside_list_count: accepted.length } : {}) } : {};
}

function withheldView(run: RunState): JsonObject {
  if (!run.withheld.length) return {};
  return { withheld: { count: run.withheld.length, reason: run.withheld[0]!.reason, [sections.targets]: capped(run.withheld).map((entry) => ({ name: entry.name, id: entry.id, found_through: entry.found_through })) } };
}

function foreign(run: RunState, records: readonly unknown[], offset: number): JsonObject {
  const found = records.map((record, index) => ({ index: offset + index, held: record !== null && typeof record === "object" ? run.origins.get(record) : undefined })).filter((entry) => entry.held !== undefined);
  return found.length ? { in_kind_only: found.map((entry) => ({ index: entry.index, found_through: entry.held!.operation, record: json(entry.held!.record) })) } : {};
}

function outcomeOf(run: RunState, item: RunItem | undefined, step: string): string {
  if (item !== undefined && run.in_flight?.item === item && run.in_flight.step === step) return invoked.in_progress;
  const result = item?.steps.get(step);
  const waiting = run.status === statuses.needs_confirmation;
  if (result !== undefined && (result.outcome !== stepOutcomes.awaiting_confirmation || waiting)) return result.outcome;
  return run.status === statuses.stopped || run.status === statuses.failed ? stepOutcomes.not_sent : waiting ? stepOutcomes.awaiting_confirmation : limits.not_started_outcome;
}

function itemOutcomes(run: RunState, item: RunItem): JsonObject {
  const outcomes: JsonObject = {};
  for (const step of run.plan.steps) {
    if (step.role !== roles.goal || runsOnce(run, step.key) || !appliesToItem(step, item)) continue;
    outcomes[step.key] = outcomeOf(run, item, step.key);
  }
  return outcomes;
}

function returnedView(item: RunItem): JsonObject {
  const returned = [...item.steps.entries()].flatMap(([step, result]) => (result.returned ?? []).map((entry) => ({ step, for: entry.ref, value: entry.value })));
  return returned.length ? { returned } : {};
}

function onceView(run: RunState): JsonObject {
  const once = run.plan.set?.once ?? [];
  if (!once.length) return {};
  return {
    once: once.map((key) => {
      const step = run.plan.steps.find((candidate) => candidate.key === key);
      const result = run.once?.steps.get(key);
      return {
        step: key, operation: step?.operation ?? "", name: step?.name ?? "", outcome: outcomeOf(run, run.once, key),
        ...(result?.http_status === undefined ? {} : { http_status: result.http_status }), ...(result?.error === undefined ? {} : { error: json(result.error) }), ...(result?.note === undefined ? {} : { note: result.note }),
        ...(result?.returned === undefined ? {} : { returned: result.returned.map((entry) => ({ for: entry.ref, value: entry.value })) }),
      };
    }),
  };
}

function filledBy(run: RunState, steps: ReadonlySet<string>): JsonObject {
  const items = run.items ?? [];
  const filled = run.plan.inputs.flatMap((input) => {
    const binding = input.binding;
    if (binding?.kind !== bindings.hand_over || !steps.has(input.step)) return [];
    const holder = runsOnce(run, binding.step) ? run.once : items.length === 1 ? items[0] : undefined;
    const entry = holder?.steps.get(binding.step)?.returned?.find((candidate) => candidate.ref === input.ref);
    const producer = run.plan.steps.find((candidate) => candidate.key === binding.step);
    const given = run.plan.inputs.flatMap((other) => {
      const value = other.step === binding.step && other.binding?.kind === bindings.value ? other.binding.value : undefined;
      const scalar = typeof value === "string" || typeof value === "number" || typeof value === "boolean";
      return scalar && String(value).length <= limits.max_given_length ? [{ ref: other.ref, value }] : [];
    });
    return entry === undefined ? [] : [{ ref: input.ref, value: entry.value, returned_by: binding.step, operation: producer?.operation ?? "", name: producer?.name ?? "", ...(given.length ? { given } : {}) }];
  });
  return filled.length ? { filled_by_earlier_steps: filled } : {};
}

function statedView(run: RunState): JsonObject[] {
  return [
    ...run.plan.inputs.filter((input) => input.said !== undefined).map((input) => ({ ref: input.ref, said: input.said!, binding: json(input.binding?.kind === bindings.set && input.binding.files !== undefined && "files" in input.binding.files
      ? { ...input.binding, files: { count: input.binding.files.files.length } }
      : input.binding ?? null), ...(input.mapped_from === undefined || input.binding?.kind !== bindings.value ? {} : { read_as: interleave(texts.mapped_from, [JSON.stringify(input.binding.value), JSON.stringify(input.mapped_from)]) }) })),
    ...run.chosen.map((entry) => ({ ref: entry.ref, said: entry.said, chosen: entry.name })),
  ];
}

function stageView(run: RunState): JsonObject {
  if (!run.sent) return {};
  if (run.status === statuses.needs_answer) return { between_stages: texts.stage_needs_answer };
  if (run.status !== statuses.needs_confirmation || run.confirmation === undefined) return {};
  return { between_stages: texts.stage_needs_confirmation };
}

function pendingItem(run: RunState, write: PendingWrite): RunItem | undefined {
  return runsOnce(run, write.step) ? undefined : (run.items ?? []).find((item) => item.index === write.item);
}

interface RepeatedReads {
  readonly per: ReadonlyMap<RunItem, JsonObject[]>;
  readonly result?: JsonObject;
}

function repeatedSteps(run: RunState): PlanStep[] {
  const items = run.items ?? [];
  if (items.length <= limits.singular && !run.plan.sets) return [];
  return run.plan.steps.filter((step) => step.role === roles.goal && step.effect === effects.read && !runsOnce(run, step.key) && items.some((item) => item.steps.get(step.key)?.records !== undefined));
}

function repeatedRecords(run: RunState, step: string, offset: number, limit: number): { total: number; rows: { parent: JsonObject; record: unknown }[] } {
  const rows: { parent: JsonObject; record: unknown }[] = [];
  let total = 0;
  for (const item of run.items ?? []) {
    const records = item.steps.get(step)?.records ?? [];
    const start = Math.max(offset - total, 0);
    const count = limit - rows.length;
    if (count > 0) {
      for (const record of records.slice(start, start + count)) rows.push({ parent: { name: item.name, id: item.identity ?? null }, record });
    }
    total += records.length;
  }
  return { total, rows };
}

function repeatedReads(run: RunState): RepeatedReads {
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

function itemView(run: RunState, item: RunItem, targets: Targets, reads?: ReadonlyMap<RunItem, JsonObject[]>): JsonObject {
  const notes = [...item.steps.values()].map((result) => result.note).filter((note): note is string => note !== undefined).map((note) => worded(run, note));
  const tokens = [...item.steps.values()].map((result) => result.handle_tokens).filter((entry) => entry !== undefined);
  const errorsSeen = [...item.steps.entries()].filter(([, result]) => result.error !== undefined).map(([step, result]) => ({ step, http_status: result.http_status ?? null, error: json(result.error) }));
  const failures = reasons(item);
  const answered = [...item.steps.entries()].flatMap(([step, result]) => {
    const response = result.result?.response;
    const headers = isObject(response) && isObject(response.headers) ? response.headers : {};
    const absent = isObject(response) && Array.isArray(response.headers_not_sent) ? response.headers_not_sent : [];
    return ending.includes(result.outcome) && (Object.keys(headers).length || absent.length) ? [{ step, http_status: result.http_status ?? null, ...(Object.keys(headers).length ? { headers: json(headers) } : {}), ...(absent.length ? { headers_not_sent: json(absent) } : {}) }] : [];
  });
  return {
    ...(item.setRef ? { set: item.setRef } : {}), ...(item.name.length ? { item: item.name } : {}), ...itemTarget(targets, item), outcomes: itemOutcomes(run, item), ...returnedView(item),
    ...(reads?.get(item) === undefined ? {} : { reads: reads.get(item)! }),
    ...(notes.length ? { notes } : {}), ...(tokens.length ? { handle_tokens: json(Object.assign({}, ...tokens)) } : {}), ...(errorsSeen.length ? { errors: errorsSeen } : {}), ...(failures.length ? { failures } : {}), ...(answered.length ? { accepted: answered } : {}),
  };
}

function settled(state: string): boolean {
  return state === invoked.completed || ending.includes(state);
}

function recordState(outcomes: JsonObject): string {
  const all = Object.values(outcomes).map(String);
  return all.find((outcome) => !settled(outcome)) ?? all.find((outcome) => outcome !== invoked.completed) ?? invoked.completed;
}

function tally(counts: Record<string, number>, outcome: string): void {
  counts[outcome] = (counts[outcome] ?? 0) + 1;
}

function reasons(item: RunItem): JsonObject[] {
  return [...item.steps.entries()].flatMap(([step, result]) => {
    if (result.outcome === invoked.completed) return [];
    const reported = result.result?.operation_error;
    const source = result.error ?? (isObject(reported) ? reported : undefined);
    if (source === undefined) return [];
    const stated = Object.fromEntries(reasonMembers.filter((member) => source[member] !== undefined).map((member) => [member, json(source[member])]));
    return [{ step, ...(result.http_status === undefined ? {} : { http_status: result.http_status }), ...stated }];
  });
}

function unfinished(run: RunState, item: RunItem, targets: Targets): JsonObject | undefined {
  const outcomes = itemOutcomes(run, item);
  const state = recordState(outcomes);
  if (settled(state)) return undefined;
  const notes = [...new Set([...item.steps.values()].map((result) => result.note).filter((note): note is string => note !== undefined))];
  const failures = reasons(item);
  return { item: item.name, ...(item.setRef ? { set: item.setRef } : {}), ...itemTarget(targets, item), state, outcomes, ...(notes.length ? { notes } : {}), ...(failures.length ? { failures } : {}) };
}

function countBy(counts: Record<string, number>, outcome: string, change: number): void {
  const next = (counts[outcome] ?? 0) + change;
  if (next === 0) delete counts[outcome];
  else counts[outcome] = next;
}

function recordProgressView(run: RunState, items: readonly RunItem[], targets: Targets, stage: RecordRun): JsonObject {
  const basis = run.status;
  const held = recordProgress.get(stage);
  const current: RecordProgress = held !== undefined && held.basis === basis ? held : {
    basis, counts: {}, targets: {}, steps: {}, previous: new Map(), unfinished: new Set(),
  };
  const changed = new Set(current === held ? stage.changedItems : items);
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
  recordProgress.set(stage, current);
  stage.changedItems.clear();
  const open: JsonObject[] = [];
  for (const item of current.unfinished) {
    if (open.length >= limits.max_names) break;
    open.push(unfinished(run, item, targets)!);
  }
  return {
    counts: {
      records: { ...current.counts },
      steps: Object.fromEntries(Object.entries(current.steps).map(([step, counts]) => [step, { ...counts }])),
      ...(items[0]?.batch === undefined ? {} : { targets: { ...current.targets } }),
    },
    ...(current.unfinished.size ? { not_completed_count: current.unfinished.size, [sections.not_completed]: bytePage(open, pageBytes(run)) } : {}),
  };
}

function progress(run: RunState, items: readonly RunItem[], targets: Targets): JsonObject {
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

function waitingOn(run: RunState): JsonObject {
  const flight = run.in_flight;
  if (flight === undefined) return {};
  const item = flight.item;
  return { waiting_on: { step: flight.step, ...(item.name.length ? { item: item.name } : {}), ...(item.identity === undefined ? {} : { id: json(item.identity) }) } };
}

function skipSays(accepted = false): string {
  return texts.on_failure_skip + (accepted ? texts.on_failure_skip_accepted : "");
}

function writeRequest(write: PendingWrite, item: RunItem | undefined): JsonObject {
  const display = write.composed.display;
  return { ...(item === undefined || item.name.length === 0 ? {} : { item: item.name }), ...(item?.identity === undefined ? {} : { id: json(item.identity) }), method: json(display.method), url: json(display.url), ...(display.body === undefined ? {} : { body: json(display.body) }), ...(isObject(display.headers) && Object.keys(display.headers).length ? { headers: json(display.headers) } : {}) };
}

function setGroups(run: RunState, selection: Selection, items: readonly RunItem[], targets: Targets): JsonObject {
  const groups = new Map<unknown, { name: string; id: JsonValue; count: number; targets: JsonObject[] }>();
  for (const item of items) {
    const owner = item.outer;
    if (owner === undefined) continue;
    const group = groups.get(owner) ?? { name: owner.name, id: owner.identity, count: 0, targets: [] };
    groups.set(owner, group);
    group.count += 1;
    if (group.targets.length < limits.max_names && groups.size <= limits.max_names) {
      group.targets.push({ ...(targets.get(item.record) ?? { name: selection.names[item.index] ?? "", id: json(item.identity ?? null) }), ...(item.withheld === undefined ? {} : { withheld: true }) });
    }
  }
  const seen = capped([...groups.values()]).map(({ targets, ...group }) => ({ ...group, [sections.targets]: targets }));
  return { group_count: groups.size, groups: run.recordRun === undefined ? seen : bytePage(seen, pageBytes(run)) };
}

function callerScope(run: RunState, set = run.plan.set): JsonObject {
  const scoped = run.plan.steps.filter((step) => (step.key === set?.ref || step.key === set?.outer || set?.ancestors?.includes(step.key)) && step.source?.[KEYS.scope] === listScopes.caller).map((step) => step.source![KEYS.collection]);
  return scoped.length ? { scope: interleave(texts.caller_scope_of, [[...new Set(scoped)].join(texts.list_separator)]) } : {};
}

function conditionRecord(run: RunState, condition: SetCondition): string {
  const selection = condition.resource_step === undefined ? undefined : run.selections.get(condition.resource_step);
  const name = selection?.names[0];
  const id = selection?.identities[0];
  if (name === undefined && (id === undefined || id === null)) return JSON.stringify(condition.match ?? condition.value ?? null);
  if (id === undefined || id === null || String(id) === name) return name ?? String(id);
  return interleave(texts.named_with_id, [name === undefined || name.length === 0 ? texts.unnamed : name, String(id)]);
}

function subject(member: string): string {
  return isArrayMember(member) ? interleave(texts.condition_says.array_subject, [member]) : member;
}

function boundSays(condition: SetCondition, member: string): string {
  const says = texts.condition_says;
  const date = condition.compare === compareModes.date;
  const clauses = testReadings(condition).map((reading) => {
    if (reading.kind === "present") return interleave(says.present, [member]);
    if (reading.kind === "equal" || reading.kind === "less_equal" || reading.kind === "greater_equal" || reading.kind === "field") return interleave(says[reading.kind], [subject(member), JSON.stringify(reading.operand)]);
    if (reading.kind === "absent") return isArrayMember(member) ? interleave(says.absent_array, [member]) : interleave(condition.compare === compareModes.date || condition.compare === compareModes.number ? says.absent : says.absent_empty, [member]);
    const stated = JSON.stringify(reading.operand);
    if (!date) return interleave(reading.kind === "less" ? says.number_below : says.number_above, [subject(member), stated]);
    const parts = reading.kind === "less" ? reading.whole_day ? says.date_before_day : says.date_before : reading.whole_day ? says.date_after_day : says.date_after;
    return interleave(parts, [subject(member), reading.at ?? stated, stated]);
  });
  const absentOnly = testReadings(condition).some((reading) => reading.kind === "absent");
  return clauses.join(says.clause_separator) + (condition.comparison === undefined ? "" : interleave(says.units, [condition.comparison.unit])) + (absentOnly ? "" : condition.or_absent === true ? says.or_absent : says.unreadable_not_selected);
}

function countSays(child: NonNullable<SetCondition["child"]>, named: string, predicate: string): string {
  const says = texts.condition_says.aggregate;
  const comparisons: Readonly<Partial<Record<TestReading["kind"], readonly string[]>>> = says.comparisons;
  const threshold = testReadings(child.count!).flatMap((reading) => {
    const parts = comparisons[reading.kind];
    return parts === undefined ? [] : [interleave(parts, [JSON.stringify(reading.operand)])];
  }).join(says.join);
  const subject = child.distinct_by === undefined ? says.records : interleave(says.distinct, [shortMember(child.records, child.distinct_by)]);
  return interleave(says.description, [named, subject, threshold, predicate || says.all_children]);
}

function conditionSays(run: RunState, records: string, condition: SetCondition): string {
  const says = texts.condition_says;
  if (condition.branches !== undefined) return interleave(says.group, [condition.branches.map((branch) => branch.map((entry) => conditionSays(run, records, entry)).join(says.all_join)).join(says.any_join)]);
  if (condition.group !== undefined) return interleave(says.group, [condition.group.of.map((entry) => conditionSays(run, records, entry)).join(condition.group.operator === "all_of" ? says.all_join : says.any_join)]);
  if (condition.coalesce !== undefined) {
    const { coalesce, ...test } = condition;
    return interleave(says.coalesce, [coalesce.map((field) => shortMember(records, field)).join(texts.list_separator), conditionSays(run, records, test)]);
  }
  const alternatives = condition.alternatives;
  const member = shortMember(records, condition.member);
  const array = isArrayMember(member);
  if (condition.compare === compareModes.child_list && condition.child !== undefined) {
    const child = condition.child;
    const step = run.plan.steps.find((candidate) => candidate.key === child.step);
    const inner = child.where.map((entry) => conditionSays(run, child.records, entry)).join(says.clause_separator);
    const named = step === undefined ? child.operation : interleave(says.list_named, [step.name, step.operation]);
    if (child.count !== undefined) return countSays(child, named, inner);
    if (child.latest !== undefined) return interleave(says.latest_where, [named, shortMember(child.records, child.latest.member), child.latest.basis, inner]);
    if (child.none === true) return child.where.length === 0 ? interleave(says.child_empty, [named]) : interleave(says.child_none, [named, inner]);
    return interleave(says.child_list, [named, inner]);
  }
  const fragment = fragmentSays(condition);
  if (fragment !== undefined) return interleave(array ? texts.condition_fragment_array : texts.condition_fragment, [member, fragment]);
  if (alternatives !== undefined) {
    const parts = excludesValues(alternatives.operator) ? array ? texts.condition_none_of_array : texts.condition_none_of : array ? texts.condition_any_of_array : texts.condition_any_of;
    const values = alternatives.of.map((alternative) => alternative.resource_step === undefined ? fragmentSays(alternative) ?? JSON.stringify(alternative.value ?? null) : conditionRecord(run, alternative));
    return interleave(parts, [member, values.join(texts.list_separator)]);
  }
  if (condition.tests !== undefined) return boundSays(condition, member);
  if (condition.resource_step !== undefined) return interleave(says.identity, [subject(member), conditionRecord(run, condition)]);
  const parts = condition.compare === compareModes.value ? says.value : condition.compare === compareModes.fixed_values ? says.fixed : says.identity;
  return interleave(parts, [subject(member), JSON.stringify(condition.value ?? null) + (condition.mapped_from === undefined ? "" : interleave(says.mapped_from, [JSON.stringify(condition.mapped_from)]))]);
}

function absentSelected(selection: Selection, records: string, condition: SetCondition): string {
  const adds = excludesValues(condition.alternatives?.operator) || condition.or_absent === true || testReadings(condition).some((reading) => reading.kind === "absent");
  if (!adds || condition.compare === compareModes.child_list) return "";
  const without = selection.records.filter((record) => memberValues(record, records, condition.member).every((value) => value === undefined || value === null)).length;
  return interleave(texts.condition_says.absent_count, [String(without), String(selection.records.length)]);
}

function conditionsReadAs(run: RunState, set = run.plan.set): JsonObject {
  const binding = run.plan.inputs.find((input) => input.ref === set?.ref)?.binding;
  const records = run.plan.steps.find((step) => step.key === set?.ref)?.source?.[KEYS.records];
  if (binding?.kind !== bindings.set || records === undefined) return {};
  const selection = run.selections.get(set!.ref);
  const sentences = binding.where.map((condition) => conditionSays(run, records, condition) + (selection === undefined ? "" : absentSelected(selection, records, condition)));
  return sentences.length ? { conditions_read_as: sentences } : {};
}

function lookedUp(run: RunState, steps: ReadonlySet<string>): JsonObject {
  const root = (ref: string, seen = new Set<string>()): string => {
    const binding = run.plan.inputs.find((input) => input.ref === ref)?.binding;
    if (seen.has(ref) || binding?.kind !== bindings.same_as && binding?.kind !== bindings.context) return ref;
    return root(binding.ref, seen.add(ref));
  };
  const refs = new Set(run.plan.inputs.filter((input) => steps.has(input.step)).map((input) => root(input.ref)));
  const found = run.plan.steps.flatMap((step) => {
    if (step.role !== roles.lookup || step.serves === undefined || !refs.has(step.serves) || step.source === undefined) return [];
    const selection = run.selections.get(step.key);
    return selection === undefined ? [] : selection.records.map((record) => ({ for: step.serves!, list: step.source![KEYS.collection], ...targetsOf(run, step, selection).get(record) }));
  });
  for (const ref of refs) {
    const picked = run.picked.get(ref);
    if (picked === undefined) continue;
    const step = { key: ref, source: picked.source, ...(picked.list === undefined ? {} : { list: picked.list }) } as PlanStep;
    found.push(...picked.selection.records.map((record) => ({ for: ref, list: picked.source[KEYS.collection], ...targetsOf(run, step, picked.selection).get(record), chosen: true })));
  }
  return found.length ? { [sections.targets]: capped(found), ...cutTargets(found.length) } : {};
}

function unnamedView(targets: Targets): JsonObject {
  const unnamed = [...targets.values()].filter((target) => target.no_name === true).length;
  return unnamed ? { unnamed: interleave(texts.unnamed_targets, [String(unnamed), String(targets.size)]) } : {};
}

function laterView(run: RunState, writes: readonly (PendingWrite | ReviewedWrite)[], count: number): JsonObject {
  const follows = run.plan.steps.some((step) => step.role === roles.goal && step.effect === effects.write && !runsOnce(run, step.key));
  return follows && writes.every((write) => runsOnce(run, write.step)) ? { confirmed_later: interleave(count === limits.singular ? texts.set_confirmed_later_one : texts.set_confirmed_later, [String(count)]) } : {};
}

function pageBytes(run: RunState): number {
  return run.recordRun === undefined ? limits.file_batch.manifest_page_bytes : limits.record_batch.manifest_page_bytes;
}

function bytePage<T>(entries: readonly T[], maxBytes: number): T[] {
  const page: T[] = [];
  let bytes = Buffer.byteLength(JSON.stringify(page));
  for (const entry of entries) {
    const length = Buffer.byteLength(JSON.stringify(entry)) + 1;
    if (bytes + length > maxBytes) {
      if (page.length === 0) page.push(entry);
      break;
    }
    bytes += length;
    page.push(entry);
  }
  return page;
}

function reviewedRequest(run: RunState, write: ReviewedWrite): JsonObject {
  const item = runsOnce(run, write.step) ? undefined : run.items?.[write.item];
  return {
    step: write.step, ...(item === undefined ? {} : { item: item.name, id: item.identity! }),
    ...write.request, files: [...write.files], request_sha256: write.review_sha256,
    ...(write.after === undefined ? {} : { after: write.after }),
    ...(write.accepted_only === undefined ? {} : { starts_work: texts.starts_work }),
  };
}

function reviewedConfirmation(run: RunState, reviewed: readonly ReviewedWrite[]): JsonObject {
  const confirmation = run.confirmation!;
  const first = reviewed.slice(0, limits.max_shown_writes).map((write) => reviewedRequest(run, write));
  const shown = bytePage(first, limits.file_batch.manifest_page_bytes);
  const files = run.fileRun!.fileSample.map((entry) => entry.file);
  const writes = run.plan.steps.flatMap((step) => {
    const requests = run.fileRun!.requestCounts.get(step.key);
    if (requests === undefined) return [];
    const sample = shown.filter((write) => write.step === step.key);
    const files = run.fileRun!.fileSample.filter((entry) => entry.step === step.key).map((entry) => entry.file);
    return [{ step: step.key, operation: step.operation, name: step.name, requests, shown: sample, ...(files.length ? { files } : {}) }];
  });
  const startsWork = reviewed.some((write) => write.accepted_only === true);
  const count = run.items?.length ?? 0;
  return {
    digest: confirmation.digest, requests: reviewed.length, [sections.writes]: writes,
    goal: { need: run.request.goal.need.said },
    ...(shown.length < reviewed.length ? { shown_count: shown.length, rest: texts.file_review_rest } : {}),
    ...(files.length ? { files } : {}),
    set: { count, records_read: count, bytes: run.fileRun!.totalBytes,
      ...(runsOnce(run, reviewed[0]!.step) ? { confirmed_later: interleave(count === limits.singular ? texts.set_confirmed_later_one : texts.set_confirmed_later, [String(count)]) } : {}),
    },
    ...filledBy(run, new Set(shown.map((write) => String(write.step)))),
    ...(run.on_failure === undefined ? {} : { on_failure: skipSays(startsWork) }),
    ...(confirmation.skip_digest === undefined ? {} : { on_failure: texts.on_failure_stop, failure_question: texts.failure_question, skip_failures: { digest: confirmation.skip_digest, says: skipSays(startsWork) + texts.skip_failures_choice } }),
  };
}

function filesOf(writes: readonly PendingWrite[]): JsonObject {
  const files = writes.flatMap((write) => filesIn(write.composed.display.body));
  return files.length ? { files } : {};
}

function confirmationView(run: RunState, targets: Targets): JsonObject | undefined {
  const confirmation = run.confirmation;
  if (confirmation === undefined) return undefined;
  if (confirmation.reviewed !== undefined && run.fileRun !== undefined) return reviewedConfirmation(run, confirmation.reviewed);
  const items = run.items ?? [];
  const entries = confirmation.reviewed ?? confirmation.writes;
  const byStep = new Map<string, { count: number; sample: (PendingWrite | ReviewedWrite)[]; after?: string; startsWork: boolean }>();
  for (const write of entries) {
    const group: { count: number; sample: (PendingWrite | ReviewedWrite)[]; after?: string; startsWork: boolean } = byStep.get(write.step) ?? { count: 0, sample: [], startsWork: false };
    group.count += 1;
    if (group.sample.length < limits.max_shown_writes) group.sample.push(write);
    if (group.after === undefined && write.after !== undefined) group.after = write.after;
    group.startsWork ||= write.accepted_only === true;
    byStep.set(write.step, group);
  }
  const writes = [...byStep.entries()].map(([key, group]) => {
    const step = run.plan.steps.find((candidate) => candidate.key === key);
    const previews = group.sample.map((write) => "composed" in write ? writeRequest(write, pendingItem(run, write)) : reviewedRecordRequest(run, write, false));
    const shown = run.recordRun === undefined ? previews : bytePage(previews, pageBytes(run));
    const files = confirmation.reviewed === undefined
      ? filesOf(confirmation.writes.filter((write) => write.step === key))
      : { files: group.sample.flatMap((write) => "files" in write ? [...write.files] : []) };
    return {
      step: key, operation: step?.operation ?? "", name: step?.name ?? "", requests: group.count,
      ...(group.after === undefined ? {} : { condition: interleave(texts.conditional, [group.after]) }),
      shown,
      ...(Array.isArray(files.files) && files.files.length ? files : {}),
      ...(group.count > shown.length ? { shown_count: shown.length, rest: texts.writes_rest } : {}),
      ...(group.startsWork ? { starts_work: texts.starts_work } : {}),
    };
  });
  const set = run.plan.set;
  const selection = set === undefined ? undefined : run.selections.get(set.ref);
  const batches = items.some((item) => item.batch !== undefined) ? items.length : 0;
  const lookups = [...run.selections.entries()].filter(([step, held]) => step !== set?.ref && held.read.in_kind !== undefined).map(([step, held]) => ({ step, ...kinView(run, held.read, held) }));
  const batchFacts = [String(batches), String(items[0]?.batch?.records.length ?? 0)];
  const withheldIds = new Set(run.withheld.map((entry) => entry.id));
  const passing = run.on_failure !== undefined;
  const startsWork = [...byStep.values()].some((entry) => entry.startsWork);
  return {
    digest: confirmation.digest,
    ...(passing || confirmation.skip_digest !== undefined ? { on_failure: passing ? skipSays(startsWork) : texts.on_failure_stop } : {}),
    ...(confirmation.skip_digest === undefined ? {} : { failure_question: texts.failure_question, skip_failures: { digest: confirmation.skip_digest, says: skipSays(startsWork) + texts.skip_failures_choice, ...(batches > 1 ? { separate_requests: interleave(texts.separate_requests_skip, batchFacts) } : {}) } }),
    goal: { need: run.request.goal.need.said },
    stated: statedView(run),
    ...filledBy(run, new Set(byStep.keys())),
    ...(run.conversions.length === 0 ? {} : { converted: capped(run.conversions).map((entry) => ({ says: convertedSays(entry), ref: entry.ref, read: entry.read, sent: entry.sent })) }),
    ...lookedUp(run, new Set(byStep.keys())),
    ...(run.plan.sets ? { sets: run.plan.sets.map((group) => {
      const selected = run.selections.get(group.ref);
      return { ref: group.ref, step: group.step, count: selected?.records.length ?? 0, records_read: selected?.read.records.length ?? 0,
        ...(selected ? { list_complete: selected.read.complete, ...conditionsReadAs(run, group), ...callerScope(run, group), ...kinView(run, selected.read, selected), ...outsideView(selected), ...(selected.excluded?.length ? { excluded: json(selected.excluded) } : {}) } : {}) };
    }) } : selection === undefined ? {} : {
      set: {
        count: selection.records.length, sent_to: selection.records.length - run.withheld.length, records_read: selection.read.records.length,
        ...laterView(run, entries, selection.records.length - run.withheld.length),
        ...conditionsReadAs(run),
        ...unnamedView(targets),
        ...(set?.outer === undefined
          ? { [sections.targets]: capped(selection.records).map((record, index) => ({ ...(targets.get(record) ?? { name: selection.names[index] ?? "", id: json(selection.identities[index] ?? null) }), ...(origin(run, record) === undefined ? {} : { found_through: origin(run, record)! }), ...(withheldIds.has(selection.identities[index] ?? null) ? { withheld: true } : {}) })), ...cutTargets(selection.records.length) }
          : setGroups(run, selection, items, targets)),
        ...callerScope(run),
        ...kinView(run, selection.read, selection),
        ...(selection.unreadable === undefined ? {} : { unreadable: selection.unreadable.map((entry) => ({ says: unreadableSays(entry), member: entry.member, count: entry.count, example: entry.example })) }),
        ...(selection.gone === undefined ? {} : { gone: { says: goneSays(selection.gone), count: selection.gone.length, [sections.records]: capped(selection.gone).map((entry) => ({ name: entry.name, id: entry.id, list: entry.list, ...(entry.http_status === undefined ? {} : { http_status: entry.http_status }), ...(entry.error_code === undefined ? {} : { error_code: entry.error_code }) })) } }),
        ...(selection.excluded === undefined ? {} : { excluded: selection.excluded.map((entry) => ({ says: excludedSays(entry), count: entry.names.length, names: capped(entry.names) })) }),
      },
    }),
    ...withheldView(run),
    ...acceptedOutside(run),
    ...(run.recordRun === undefined ? {} : { requests: entries.length, targets_read: { [readNames.targets]: true }, evidence_read: { [readNames.evidence]: true } }),
    ...(lookups.length ? { in_kind_lookups: lookups } : {}),
    ...(batches > 1 ? { separate_requests: interleave(passing ? texts.separate_requests_skip : texts.separate_requests, batchFacts) } : {}),
    [sections.writes]: writes,
  };
}

function resultView(run: RunState): JsonObject | undefined {
  const items = run.items ?? [];
  if (items.length !== 1) return undefined;
  const goals = run.plan.steps.filter((step) => step.role === roles.goal);
  const last = [...goals].reverse().map((step) => items[0]!.steps.get(step.key)).find((result) => result?.result !== undefined);
  return last?.result === undefined ? undefined : json(last.result) as JsonObject;
}

function reviewedRecordRequest(run: RunState, write: ReviewedWrite, paging: boolean): JsonObject {
  const item = runsOnce(run, write.step) ? undefined : run.items?.[write.item];
  return {
    ...(item === undefined || item.name.length === 0 ? {} : { item: item.name }),
    ...(item?.identity === undefined ? {} : { id: item.identity }),
    ...(item?.setRef ? { set: item.setRef } : {}),
    ...(item === undefined ? {} : { request_item: item.index, ...(item.batch === undefined ? {} : { record_count: item.batch.records.length }) }),
    ...(item?.outer === undefined ? {} : { parent: { name: item.outer.name, id: item.outer.identity } }),
    ...write.request, request_sha256: write.review_sha256,
    ...(write.files.length ? { files: [...write.files] } : {}),
    ...(paging && write.after !== undefined ? { after: write.after } : {}),
  };
}

function recordTargetPage(run: RunState, offset: number, limit: number): JsonObject {
  const first = run.plan.set?.ref ?? run.items?.[0]?.batch_for;
  const refs = run.plan.set === undefined ? (first === undefined ? [] : [first]) : selectionRefs(run);
  const targets = run.plan.set === undefined ? targetsOf(run, run.plan.steps.find((step) => step.key === first), first ? run.selections.get(first) : undefined) : setTargets(run);
  let total = 0;
  const rows: JsonObject[] = [];
  for (const ref of refs) {
    const selection = run.selections.get(ref);
    if (!selection) continue;
    const start = Math.max(0, offset - total);
    const end = Math.min(selection.records.length, start + limit - rows.length);
    for (let at = start; at < end; at++) {
      const record = selection.records[at];
      const item = run.recordRun!.targetItems.get(total + at);
      const proof = record !== null && typeof record === "object" ? run.unlisted.get(record) : undefined;
      const provenance = origin(run, record);
      rows.push({
        ...(run.plan.sets || run.plan.set?.collections ? { set: ref } : {}),
        ...(targets.get(record) ?? { name: selection.names[at] ?? "", id: selection.identities[at] ?? null }),
        ...(item === undefined || item.withheld !== undefined ? { withheld: true } : { request_item: item.index }),
        ...(item?.outer === undefined ? {} : { parent: { name: item.outer.name, id: item.outer.identity } }),
        ...(proof === undefined ? {} : { outside_list: json(proof) }),
        ...(provenance === undefined ? {} : { found_through: provenance }),
      });
    }
    total += selection.records.length;
  }
  return filePage(run, offset, total, sections.targets, rows);
}

function recordEvidencePage(run: RunState, offset: number, limit: number): JsonObject {
  const entries: JsonObject[] = [];
  let total = 0;
  const append = (step: string, key: "in_kind" | "outside_list", facts: readonly unknown[]): void => {
    const start = Math.max(offset - total, 0);
    const count = limit - entries.length;
    if (count > 0) for (const fact of facts.slice(start, start + count)) entries.push({ step, [key]: json(fact) });
    total += facts.length;
  };
  for (const [step, selection] of run.selections) {
    append(step, "in_kind", selection.read.in_kind ?? []);
    append(step, "outside_list", selection.outside_list ?? []);
  }
  return filePage(run, offset, total, sections.evidence, entries);
}

function filePage(run: RunState, offset: number, total: number, key: string, entries: readonly JsonObject[], fields: JsonObject = {}): JsonObject {
  const shown = bytePage(entries, pageBytes(run));
  const next = offset + shown.length;
  return { run_id: run.id, ...fields, total, offset, [key]: shown, ...(next < total ? { next_offset: next } : {}) };
}

function readView(run: RunState, read: unknown): JsonObject {
  if (!isObject(read)) throw new ApiOperationsError(errors.read_invalid.code, errors.read_invalid.message);
  const { offset, limit } = page(read);
  if (read[readNames.choices] === true) {
    const question = run.questions.find((entry) => typeof entry.facts?.records_read === "number");
    if (question === undefined) throw new ApiOperationsError(errors.read_invalid.code, errors.read_invalid.message);
    return { run_id: run.id, ref: question.ref, total: question.facts!.candidate_count ?? 0, candidates: question.facts!.candidates ?? [] };
  }
  const readStep = read[readNames.step];
  if (read[readNames.evidence] === true && run.recordRun !== undefined) return recordEvidencePage(run, offset, limit);
  if (read[readNames.targets] === true && run.recordRun !== undefined) return recordTargetPage(run, offset, limit);
  if (read[readNames.confirmation] === true && run.confirmation !== undefined) {
    const reviewed = run.confirmation.reviewed;
    if (reviewed !== undefined) return filePage(run, offset, reviewed.length, sections.writes, reviewed.slice(offset, offset + limit).map((write) => run.recordRun === undefined ? reviewedRequest(run, write) : { step: write.step, ...reviewedRecordRequest(run, write, true) }));
    const writes = run.confirmation.writes.slice(offset, offset + limit).map((write) => ({ step: write.step, ...writeRequest(write, pendingItem(run, write)) }));
    return { run_id: run.id, total: run.confirmation.writes.length, offset, [sections.writes]: writes };
  }
  if (typeof readStep === "string") {
    if (read[readNames.records_read] !== true && repeatedSteps(run).some((step) => step.key === readStep)) {
      const { total, rows } = repeatedRecords(run, readStep, offset, limit);
      if (run.recordRun !== undefined) {
        const result = filePage(run, offset, total, sections.records, rows as unknown as JsonObject[], { step: readStep, records_say: texts.repeated_say });
        return { ...result, ...foreign(run, rows.slice(0, (result[sections.records] as JsonValue[]).length).map((entry) => entry.record), offset) };
      }
      return { run_id: run.id, step: readStep, total, offset, [sections.records]: json(rows), records_say: texts.repeated_say, ...foreign(run, rows.map((entry) => entry.record), offset) };
    }
    const selection = run.selections.get(readStep);
    const child = run.childReads.get(readStep);
    const all = read[readNames.records_read] === true ? child?.records ?? selection?.read.records : undefined;
    const parents = child?.parents ?? selection?.read.parents;
    if (run.recordRun !== undefined && (all !== undefined || selection !== undefined)) {
      const records = all ?? selection!.records;
      const slice = records.slice(offset, offset + limit);
      const rows = all === undefined || parents === undefined ? slice : slice.map((record, index) => ({ parent: parents[offset + index] ?? null, record }));
      const result = filePage(run, offset, records.length, sections.records, rows as unknown as JsonObject[], {
        step: readStep, ...(all === undefined ? {} : { records_read: true, ...(parents === undefined ? {} : { records_say: texts.parents_say }) }),
      });
      return { ...result, ...foreign(run, slice.slice(0, (result[sections.records] as JsonValue[]).length), offset) };
    }
    if (run.fileRun !== undefined && readStep === run.plan.set?.ref && selection !== undefined) {
      const rows = all ?? selection.records;
      return filePage(run, offset, rows.length, sections.records, rows.slice(offset, offset + limit) as JsonObject[], { step: readStep, ...(all === undefined ? {} : { records_read: true }) });
    }
    if (all !== undefined) return { run_id: run.id, step: readStep, records_read: true, total: all.length, offset, ...(parents === undefined ? { [sections.records]: json(all.slice(offset, offset + limit)) } : { [sections.records]: json(all.slice(offset, offset + limit).map((record, index) => ({ parent: parents[offset + index] ?? null, record }))), records_say: texts.parents_say }), ...foreign(run, all.slice(offset, offset + limit), offset) };
    if (selection !== undefined) return { run_id: run.id, step: readStep, total: selection.records.length, offset, [sections.records]: json(selection.records.slice(offset, offset + limit)), ...foreign(run, selection.records.slice(offset, offset + limit), offset) };
    const lookup = run.lookups.get(readStep);
    if (lookup !== undefined && run.recordRun !== undefined) {
      const slice = lookup.records.slice(offset, offset + limit);
      const result = filePage(run, offset, lookup.records.length, sections.records, slice as JsonObject[], { step: readStep, list_complete: lookup.complete });
      return { ...result, ...foreign(run, slice.slice(0, (result[sections.records] as JsonValue[]).length), offset) };
    }
    if (lookup !== undefined) return { run_id: run.id, step: readStep, total: lookup.records.length, offset, list_complete: lookup.complete, [sections.records]: json(lookup.records.slice(offset, offset + limit)), ...foreign(run, lookup.records.slice(offset, offset + limit), offset) };
    const scope = run.plan.sets && run.plan.steps.find((step) => step.key === readStep)?.repeat;
    const items = scope ? (run.items ?? []).filter((item) => item.setRef === scope) : run.items ?? [];
    const held = items.length === 1 ? items[0]!.steps.get(readStep)?.records : undefined;
    if (held !== undefined) return { run_id: run.id, step: readStep, total: held.length, offset, [sections.records]: json(held.slice(offset, offset + limit)), ...foreign(run, held.slice(offset, offset + limit), offset) };
    const results = items.slice(offset, offset + limit).map((item) => ({ item: item.name, outcome: item.steps.get(readStep)?.outcome ?? null, result: json(item.steps.get(readStep)?.result ?? null) }));
    if (run.fileRun !== undefined || run.recordRun !== undefined) return filePage(run, offset, items.length, sections.results, results, { step: readStep });
    return { run_id: run.id, step: readStep, total: items.length, offset, [sections.results]: results };
  }
  if (read[readNames.items] === true) {
    const items = run.items ?? [];
    const targets = setTargets(run);
    const shown = items.slice(offset, offset + limit).map((item) => itemView(run, item, targets));
    if (run.fileRun !== undefined || run.recordRun !== undefined) return filePage(run, offset, items.length, sections.items, shown);
    return { run_id: run.id, total: items.length, offset, [sections.items]: shown };
  }
  if (read[readNames.not_completed] === true) {
    const targets = setTargets(run);
    if (run.fileRun !== undefined || run.recordRun !== undefined) {
      let total = 0;
      const entries: JsonObject[] = [];
      for (const item of run.discarded === undefined ? run.items ?? [] : []) {
        if (settled(recordState(itemOutcomes(run, item)))) continue;
        if (total >= offset && entries.length < limit) entries.push(unfinished(run, item, targets)!);
        total += 1;
      }
      return filePage(run, offset, total, sections.not_completed, entries);
    }
    const open = run.discarded !== undefined ? [] : (run.items ?? []).map((item) => unfinished(run, item, targets)).filter((entry): entry is JsonObject => entry !== undefined);
    return { run_id: run.id, total: open.length, offset, [sections.not_completed]: open.slice(offset, offset + limit) };
  }
  throw new ApiOperationsError(errors.read_invalid.code, errors.read_invalid.message);
}

function readAs(run: RunState, confirmed: boolean): JsonObject {
  const own = run.plan.steps.flatMap((step) => {
    const selection = run.selections.get(step.key);
    if (step.own === undefined || step.own.where.length === 0 || selection === undefined) return [];
    return step.own.where.map((condition) => conditionSays(run, step.own!.source[KEYS.records], condition) + absentSelected(selection, step.own!.source[KEYS.records], condition));
  });
  const set = confirmed || run.plan.steps.some((step) => step.role === roles.goal && step.effect === effects.write) ? [] : conditionsReadAs(run).conditions_read_as as string[] | undefined ?? [];
  const sentences = [...own, ...set];
  return sentences.length ? { conditions_read_as: sentences } : {};
}

export function runView(run: RunState, _deps: unknown, _now: number, read?: unknown): JsonObject {
  if (read !== undefined) return readView(run, read);
  if (run.discarded !== undefined) return { run_id: run.id, status: run.status, plan_sha256: run.plan.plan_sha256, stop: { reason: run.stop?.reason ?? "", detail: run.stop?.detail ?? "" }, released: run.discarded, record_count: (run.items ?? []).length, ...onceView(run) };
  const items = run.items ?? [];
  const targets = setTargets(run);
  const confirmation = confirmationView(run, targets);
  const repeated = run.fileRun === undefined ? repeatedReads(run) : { per: new Map<RunItem, JsonObject[]>(), result: undefined };
  const nothing = readOnly(run) && run.status === statuses.completed && run.plan.set !== undefined && items.length === 0 ? { total: 0, read_for: 0, records_listed: 0 } : undefined;
  const result = run.plan.sets ? repeated.result : resultView(run) ?? repeated.result ?? nothing;
  const steps = run.plan.steps.map((step) => {
    const selection = run.selections.get(step.key);
    const lookup = selection === undefined ? run.lookups.get(step.key) : undefined;
    const child = run.childReads.get(step.key);
    const where = step.own?.where ?? [];
    const evidence = selection === undefined ? [] : selection.read.records.flatMap((record) => {
      const matched = record !== null && typeof record === "object" ? run.matched.get(record) : undefined;
      const fallback = fallbackEvidence(record, step.own?.source[KEYS.records] ?? step.source?.[KEYS.records] ?? "", where);
      if (!matched?.some((entry) => entry.lower_bound !== undefined || entry.ordering !== undefined) && !fallback.length) return [];
      const source = step.own?.source ?? step.source;
      return [{ id: source === undefined ? null : json(memberValue(record, source[KEYS.records], source[KEYS.identity]) ?? null), ...(matched === undefined ? {} : { matched_in: matched.map((entry) => ({ ...entry, records: [...entry.records] })) }), ...(fallback.length ? { coalesce: fallback } : {}) }];
    });
    return {
      step: step.key, operation: step.operation, name: step.name, role: step.role, effect: step.effect,
      ...(evidence.length ? { selection_evidence: capped(evidence), evidence_count: evidence.length } : {}),
      ...(selection === undefined ? {} : { records_read: selection.read.records.length, list_complete: selection.read.complete, selected: selection.records.length, names: capped(selection.names), ...cutNames(selection.names.length), ...unnamedNames(run, step, selection), ...readFacts(selection.read), ...kinView(run, selection.read, selection), ...outsideView(selection) }),
      ...(lookup === undefined ? {} : { records_read: lookup.records.length, list_complete: lookup.complete, ...readFacts(lookup) }),
      ...(child === undefined ? {} : { reads: child.reads, records_read: child.records_read, parents_read: child.parents_read, parents_matched: child.parents_matched }),
    };
  });
  const shown = capped(items).map((item) => itemView(run, item, targets, repeated.per));
  const file = run.fileRun;
  return {
    run_id: run.id, status: run.status, plan_sha256: run.plan.plan_sha256, steps,
    ...(file === undefined ? {} : { file_set: { phase: file.phase, files_found: file.inventory?.found.size ?? items.length, ...(file.inventory === undefined ? { bytes: file.totalBytes, files_in_phase: file.cursor } : {}), ...(file.phase === phases.review ? { requests_reviewed: file.reviewed.length } : {}), ...(file.phase === phases.send ? { approved_requests_remaining: file.approved.size } : {}) } }),
    stated: statedView(run),
    ...(run.on_failure === undefined ? {} : { on_failure: skipSays() }),
    ...stageView(run),
    ...onceView(run),
    ...(run.recordRun === undefined ? {} : { record_set: { phase: run.recordRun.phase, items_in_phase: run.recordRun.cursor, ...(run.recordRun.phase === phases.review ? { requests_reviewed: run.recordRun.reviewed.length } : { approved_requests_remaining: run.recordRun.approved.size }) } }),
    ...(items.length > 1 || run.plan.set !== undefined ? { item_count: items.length, ...(run.confirmation !== undefined && !run.sent ? {} : { [sections.items]: file === undefined && run.recordRun === undefined ? shown : bytePage(shown, pageBytes(run)) }), ...progress(run, items, targets) } : items.length === 1 ? { outcome: itemView(run, items[0]!, targets) } : {}),
    ...(run.questions.length ? { questions: json(run.questions.map(({ lookup: _lookup, ...question }) => {
      const candidates = question.facts?.candidates;
      return Array.isArray(candidates) && candidates.length > limits.candidate_preview_size
        ? { ...question, facts: { ...question.facts, candidates: candidates.slice(0, limits.candidate_preview_size) } } : question;
    })) } : {}),
    ...conditionForms(Object.fromEntries(Object.entries(run.plan.lists).filter(([key]) => run.questions.some((question) => isObject(question.answer_forms.set) && question.answer_forms.set.conditions_in === key)))),
    ...(confirmation === undefined ? {} : { confirmation }),
    ...readAs(run, confirmation !== undefined),
    ...withheldView(run),
    ...(run.stop === undefined ? {} : { stop: { reason: run.stop.reason, detail: worded(run, run.stop.detail), ...(run.stop.facts === undefined ? {} : { facts: run.stop.facts }) } }),
    ...(result === undefined ? {} : { result }),
    ...(run.notes.length ? { notes: [...new Set((file === undefined && run.recordRun === undefined ? run.notes : capped(run.notes)).map((note) => worded(run, note)))] } : {}),
    ...waitingOn(run),
    ...(run.plan.follow_ups.length ? { follow_ups: json(run.plan.follow_ups.map((entry) => ({ ...entry, [texts.follow_up_reads.member]: texts.follow_up_reads.text }))) } : {}),
  };
}
