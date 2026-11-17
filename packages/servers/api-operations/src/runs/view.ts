import { ApiOperationsError } from "../shared/errors.js";
import { isObject, type JsonObject, type JsonValue } from "../shared/json.js";
import { conditionForms, excludesValues, fragmentSays, normalized, testReadings, type PlanStep, type SetCondition } from "../planning/index.js";
import { compareModes, interleave, isArrayMember, shortMember } from "../sources/index.js";
import { runsConfig } from "./config.js";
import { convertedSays, excludedSays, goneSays, kinComplete, memberValues, recordNaming, shownRecords, unreadableSays } from "./match.js";
import type { ListRead, PendingWrite, RunItem, RunState, Selection, StepResult } from "./types.js";

const { errors, limits, texts } = runsConfig;
const ending: readonly string[] = limits.step_end.outcomes;

function json(value: unknown): JsonValue {
  return value as JsonValue;
}

function capped<T>(values: readonly T[]): T[] {
  return values.slice(0, limits.max_names);
}

function page(read: JsonObject): { offset: number; limit: number } {
  const offset = Number.isSafeInteger(read.offset) && (read.offset as number) >= 0 ? read.offset as number : 0;
  const requested = Number.isSafeInteger(read.limit) && (read.limit as number) > 0 ? read.limit as number : limits.read_default_limit;
  return { offset, limit: Math.min(requested, limits.read_max_limit) };
}

type Targets = ReadonlyMap<unknown, JsonObject>;

function cutTargets(total: number): JsonObject {
  return total > limits.max_names ? { targets_listed: limits.max_names } : {};
}

function cutNames(total: number): JsonObject {
  return total > limits.max_names ? { names_listed: limits.max_names } : {};
}

function usedMembers(run: RunState, step: PlanStep): readonly string[] {
  const binding = run.plan.inputs.find((input) => input.ref === (step.serves ?? step.key))?.binding;
  if (binding?.kind === "select") return Object.keys(binding.match ?? {});
  if (binding?.kind === "each") return [...new Set(binding.elements.flatMap((element) => Object.keys(element.match ?? {})))];
  return binding?.kind === "set" ? binding.where.filter((condition) => condition.compare !== compareModes.child_list).map((condition) => condition.member) : [];
}

function readOnly(run: RunState): boolean {
  return !run.plan.steps.some((step) => step.role === "goal" && step.effect === "write");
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
  const used = step.own === undefined ? usedMembers(run, step) : step.own.where.filter((condition) => condition.compare !== compareModes.child_list).map((condition) => condition.member);
  const unnamed = selection.records.flatMap((record, index) => {
    const naming = recordNaming(record, source, used);
    return naming.unnamed ? [{ name: selection.names[index] ?? naming.name, named_by: shortMember(source.records, naming.member) }] : [];
  });
  return unnamed.length ? { no_name_count: unnamed.length, no_name: capped(unnamed), no_name_says: interleave(texts.unnamed_names, [String(unnamed.length), String(selection.records.length)]) } : {};
}

function targetsOf(run: RunState, step: PlanStep | undefined, selection: Selection | undefined): Map<unknown, JsonObject> {
  const targets = new Map<unknown, JsonObject>();
  const source = step?.source;
  if (step === undefined || source === undefined || selection === undefined) return targets;
  const used = usedMembers(run, step);
  const shown = shownRecords(step.list, source, selection.records, selection.names, used);
  selection.records.forEach((record, index) => {
    const name = selection.names[index] ?? "";
    const { show, naming } = shown[index]!;
    targets.set(record, {
      name, id: json(selection.identities[index] ?? null),
      ...(Object.keys(show).length ? { show } : {}),
      ...(naming.unnamed ? { no_name: true, named_by: shortMember(source.records, naming.member) } : {}),
      ...(record !== null && typeof record === "object" && run.matched.has(record) ? { matched_in: run.matched.get(record)!.map((entry) => ({ list: entry.list, count: entry.count, records: [...entry.records] })) } : {}),
    });
  });
  return targets;
}

function setTargets(run: RunState): Map<unknown, JsonObject> {
  const set = run.plan.set;
  return set === undefined ? new Map() : targetsOf(run, run.plan.steps.find((step) => step.key === set.ref), run.selections.get(set.ref));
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
  if (read?.in_kind === undefined) return {};
  const only = (selection?.records ?? []).map((record, index) => origin(run, record) === undefined ? undefined : selection!.names[index] ?? "").filter((name): name is string => name !== undefined);
  return {
    in_kind: json(read.in_kind), in_kind_complete: kinComplete(read),
    ...(selection === undefined ? {} : { selected_in_kind_only: only.length, ...(only.length ? { in_kind_only_names: capped(only) } : {}) }),
    ...(selection?.undecided === undefined ? {} : { undecided: selection.undecided.length, undecided_names: capped(selection.undecided) }),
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
  return accepted.length ? { accepted_outside_list: json(accepted) } : {};
}

function withheldView(run: RunState): JsonObject {
  if (!run.withheld.length) return {};
  return { withheld: { count: run.withheld.length, reason: run.withheld[0]!.reason, targets: capped(run.withheld).map((entry) => ({ name: entry.name, id: entry.id, found_through: entry.found_through })) } };
}

function foreign(run: RunState, records: readonly unknown[], offset: number): JsonObject {
  const found = records.map((record, index) => ({ index: offset + index, held: record !== null && typeof record === "object" ? run.origins.get(record) : undefined })).filter((entry) => entry.held !== undefined);
  return found.length ? { in_kind_only: found.map((entry) => ({ index: entry.index, found_through: entry.held!.operation, record: json(entry.held!.record) })) } : {};
}

function runsOnce(run: RunState, step: string): boolean {
  return run.plan.set?.once?.includes(step) === true;
}

function outcomeOf(run: RunState, result: StepResult | undefined): string {
  return result?.outcome ?? (run.status === "stopped" || run.status === "failed" ? "not_sent" : "awaiting_confirmation");
}

function itemOutcomes(run: RunState, item: RunItem): JsonObject {
  const outcomes: JsonObject = {};
  for (const step of run.plan.steps) {
    if (step.role !== "goal" || runsOnce(run, step.key)) continue;
    outcomes[step.key] = outcomeOf(run, item.steps.get(step.key));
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
        step: key, operation: step?.operation ?? "", name: step?.name ?? "", outcome: outcomeOf(run, result),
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
    if (binding?.kind !== "hand_over" || !steps.has(input.step)) return [];
    const holder = runsOnce(run, binding.step) ? run.once : items.length === 1 ? items[0] : undefined;
    const entry = holder?.steps.get(binding.step)?.returned?.find((candidate) => candidate.ref === input.ref);
    const producer = run.plan.steps.find((candidate) => candidate.key === binding.step);
    const given = run.plan.inputs.flatMap((other) => {
      const value = other.step === binding.step && other.binding?.kind === "value" ? other.binding.value : undefined;
      const scalar = typeof value === "string" || typeof value === "number" || typeof value === "boolean";
      return scalar && String(value).length <= limits.max_given_length ? [{ ref: other.ref, value }] : [];
    });
    return entry === undefined ? [] : [{ ref: input.ref, value: entry.value, returned_by: binding.step, operation: producer?.operation ?? "", name: producer?.name ?? "", ...(given.length ? { given } : {}) }];
  });
  return filled.length ? { filled_by_earlier_steps: filled } : {};
}

function statedView(run: RunState): JsonObject[] {
  return [
    ...run.plan.inputs.filter((input) => input.said !== undefined).map((input) => ({ ref: input.ref, said: input.said!, binding: json(input.binding ?? null), ...(input.mapped_from === undefined || input.binding?.kind !== "value" ? {} : { read_as: interleave(texts.mapped_from, [JSON.stringify(input.binding.value), JSON.stringify(input.mapped_from)]) }) })),
    ...run.chosen.map((entry) => ({ ref: entry.ref, said: entry.said, chosen: entry.name })),
  ];
}

function stageView(run: RunState, now: number): JsonObject {
  if (!run.sent) return {};
  if (run.status === "needs_answer") return { between_stages: texts.stage_needs_answer };
  if (run.status !== "needs_confirmation" || run.confirmation === undefined) return {};
  return { between_stages: run.confirmation.expires <= now ? texts.stage_expired : texts.stage_needs_confirmation };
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
  if (items.length <= limits.singular) return [];
  return run.plan.steps.filter((step) => step.role === "goal" && step.effect === "read" && !runsOnce(run, step.key) && items.some((item) => item.steps.get(step.key)?.records !== undefined));
}

function repeatedRecords(run: RunState, step: string): { parent: JsonObject; record: unknown }[] {
  return (run.items ?? []).flatMap((item) => (item.steps.get(step)?.records ?? []).map((record) => ({ parent: { name: item.name, id: item.identity ?? null }, record })));
}

function repeatedReads(run: RunState): RepeatedReads {
  const per = new Map<RunItem, JsonObject[]>();
  let result: JsonObject | undefined;
  for (const step of repeatedSteps(run)) {
    const limit = typeof run.projection.max_items === "number" ? run.projection.max_items : limits.read_default_limit;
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
      per.set(item, [...per.get(item) ?? [], { step: step.key, total: held.records.length, ...read, ...(held.list_complete === undefined ? {} : { list_complete: held.list_complete }), records: json(shown), ...(shown.length < held.records.length ? { records_listed: shown.length } : {}) }]);
    }
    result = { step: step.key, total, read_for: parents, records_listed: listed, ...(listed < total ? { rest: interleave(texts.repeated_rest, [String(listed), String(total), step.key, String(listed)]) } : {}) };
  }
  return { per, ...(result === undefined ? {} : { result }) };
}

function itemView(run: RunState, item: RunItem, targets: Targets, reads?: ReadonlyMap<RunItem, JsonObject[]>): JsonObject {
  const notes = [...item.steps.values()].map((result) => result.note).filter((note): note is string => note !== undefined).map((note) => worded(run, note));
  const tokens = [...item.steps.values()].map((result) => result.handle_tokens).filter((entry) => entry !== undefined);
  const errorsSeen = [...item.steps.entries()].filter(([, result]) => result.error !== undefined).map(([step, result]) => ({ step, http_status: result.http_status ?? null, error: json(result.error) }));
  const answered = [...item.steps.entries()].flatMap(([step, result]) => {
    const response = result.result?.response;
    const headers = isObject(response) && isObject(response.headers) ? response.headers : {};
    const absent = isObject(response) && Array.isArray(response.headers_not_sent) ? response.headers_not_sent : [];
    return ending.includes(result.outcome) && (Object.keys(headers).length || absent.length) ? [{ step, http_status: result.http_status ?? null, ...(Object.keys(headers).length ? { headers: json(headers) } : {}), ...(absent.length ? { headers_not_sent: json(absent) } : {}) }] : [];
  });
  return {
    ...(item.name.length ? { item: item.name } : {}), ...itemTarget(targets, item), outcomes: itemOutcomes(run, item), ...returnedView(item),
    ...(reads?.get(item) === undefined ? {} : { reads: reads.get(item)! }),
    ...(notes.length ? { notes } : {}), ...(tokens.length ? { handle_tokens: json(Object.assign({}, ...tokens)) } : {}), ...(errorsSeen.length ? { errors: errorsSeen } : {}), ...(answered.length ? { accepted: answered } : {}),
  };
}

function settled(state: string): boolean {
  return state === "completed" || ending.includes(state);
}

function recordState(outcomes: JsonObject): string {
  const all = Object.values(outcomes).map(String);
  return all.find((outcome) => !settled(outcome)) ?? all.find((outcome) => outcome !== "completed") ?? "completed";
}

function tally(counts: Record<string, number>, outcome: string): void {
  counts[outcome] = (counts[outcome] ?? 0) + 1;
}

function reasons(item: RunItem): JsonObject[] {
  return [...item.steps.entries()].flatMap(([step, result]) => {
    if (result.outcome === "completed") return [];
    const reported = result.result?.operation_error;
    const source = result.error ?? (isObject(reported) ? reported : undefined);
    if (source === undefined) return [];
    const stated = Object.fromEntries(limits.skip_failures.reason_members.filter((member) => source[member] !== undefined).map((member) => [member, json(source[member])]));
    return [{ step, ...(result.http_status === undefined ? {} : { http_status: result.http_status }), ...stated }];
  });
}

function unfinished(run: RunState, item: RunItem, targets: Targets): JsonObject | undefined {
  const outcomes = itemOutcomes(run, item);
  const state = recordState(outcomes);
  if (settled(state)) return undefined;
  const notes = [...new Set([...item.steps.values()].map((result) => result.note).filter((note): note is string => note !== undefined))];
  const failures = reasons(item);
  return { item: item.name, ...itemTarget(targets, item), state, outcomes, ...(notes.length ? { notes } : {}), ...(failures.length ? { failures } : {}) };
}

function progress(run: RunState, items: readonly RunItem[], targets: Targets): JsonObject {
  if (run.confirmation !== undefined && !run.sent) return {};
  const records: Record<string, number> = {};
  const steps: Record<string, Record<string, number>> = {};
  const open: JsonObject[] = [];
  for (const item of items) {
    const outcomes = itemOutcomes(run, item);
    tally(records, recordState(outcomes));
    for (const [step, outcome] of Object.entries(outcomes)) tally(steps[step] ??= {}, String(outcome));
    const entry = unfinished(run, item, targets);
    if (entry !== undefined) open.push(entry);
  }
  return { counts: { records, steps }, ...(open.length ? { not_completed_count: open.length, not_completed: capped(open) } : {}) };
}

function skipSays(accepted = false): string {
  return interleave(texts.on_failure_skip, [String(limits.skip_failures.max_consecutive)]) + (accepted ? texts.on_failure_skip_accepted : "");
}

function writeRequest(write: PendingWrite, item: RunItem | undefined): JsonObject {
  const display = write.composed.display;
  return { ...(item === undefined || item.name.length === 0 ? {} : { item: item.name }), ...(item?.identity === undefined ? {} : { id: json(item.identity) }), method: json(display.method), url: json(display.url), ...(display.body === undefined ? {} : { body: json(display.body) }), ...(isObject(display.headers) && Object.keys(display.headers).length ? { headers: json(display.headers) } : {}) };
}

function setGroups(selection: Selection, items: readonly RunItem[], targets: Targets): JsonObject {
  const groups = new Map<unknown, { name: string; id: JsonValue; targets: JsonObject[] }>();
  for (const item of items) {
    const owner = item.outer;
    if (owner === undefined) continue;
    const group = groups.get(owner.record) ?? { name: owner.name, id: owner.identity, targets: [] };
    groups.set(owner.record, group);
    group.targets.push({ ...(targets.get(item.record) ?? { name: selection.names[item.index] ?? "", id: json(item.identity ?? null) }), ...(item.withheld === undefined ? {} : { withheld: true }) });
  }
  return { group_count: groups.size, groups: capped([...groups.values()]).map((group) => ({ name: group.name, id: group.id, count: group.targets.length, targets: capped(group.targets) })) };
}

function callerScope(run: RunState): JsonObject {
  const set = run.plan.set;
  const scoped = run.plan.steps.filter((step) => (step.key === set?.ref || step.key === set?.outer) && step.source?.scope === "caller").map((step) => step.source!.collection);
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
    if (reading.kind === "absent") return isArrayMember(member) ? interleave(says.absent_array, [member]) : interleave(condition.compare === compareModes.date || condition.compare === compareModes.number ? says.absent : says.absent_empty, [member]);
    const stated = JSON.stringify(reading.operand);
    if (!date) return interleave(reading.kind === "less" ? says.number_below : says.number_above, [subject(member), stated]);
    const parts = reading.kind === "less" ? reading.whole_day ? says.date_before_day : says.date_before : reading.whole_day ? says.date_after_day : says.date_after;
    return interleave(parts, [subject(member), reading.at ?? stated, stated]);
  });
  const absentOnly = testReadings(condition).some((reading) => reading.kind === "absent");
  return clauses.join(says.clause_separator) + (absentOnly ? "" : condition.or_absent === true ? says.or_absent : says.unreadable_not_selected);
}

function conditionSays(run: RunState, records: string, condition: SetCondition): string {
  const says = texts.condition_says;
  const alternatives = condition.alternatives;
  const member = shortMember(records, condition.member);
  const array = isArrayMember(member);
  if (condition.compare === compareModes.child_list && condition.child !== undefined) {
    const child = condition.child;
    const step = run.plan.steps.find((candidate) => candidate.key === child.step);
    const inner = child.where.map((entry) => conditionSays(run, child.records, entry)).join(says.clause_separator);
    const named = step === undefined ? child.operation : interleave(says.list_named, [step.name, step.operation]);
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

function conditionsReadAs(run: RunState): JsonObject {
  const set = run.plan.set;
  const binding = run.plan.inputs.find((input) => input.ref === set?.ref)?.binding;
  const records = run.plan.steps.find((step) => step.key === set?.ref)?.source?.records;
  if (binding?.kind !== "set" || records === undefined) return {};
  const selection = run.selections.get(set!.ref);
  const sentences = binding.where.map((condition) => conditionSays(run, records, condition) + (selection === undefined ? "" : absentSelected(selection, records, condition)));
  return sentences.length ? { conditions_read_as: sentences } : {};
}

function lookedUp(run: RunState, steps: ReadonlySet<string>): JsonObject {
  const root = (ref: string, seen = new Set<string>()): string => {
    const binding = run.plan.inputs.find((input) => input.ref === ref)?.binding;
    if (seen.has(ref) || binding?.kind !== "same_as" && binding?.kind !== "context") return ref;
    return root(binding.ref, seen.add(ref));
  };
  const refs = new Set(run.plan.inputs.filter((input) => steps.has(input.step)).map((input) => root(input.ref)));
  const found = run.plan.steps.flatMap((step) => {
    if (step.role !== "lookup" || step.serves === undefined || !refs.has(step.serves) || step.source === undefined) return [];
    const selection = run.selections.get(step.key);
    return selection === undefined ? [] : selection.records.map((record) => ({ for: step.serves!, list: step.source!.collection, ...targetsOf(run, step, selection).get(record) }));
  });
  for (const ref of refs) {
    const picked = run.picked.get(ref);
    if (picked === undefined) continue;
    const step = { key: ref, source: picked.source, ...(picked.list === undefined ? {} : { list: picked.list }) } as PlanStep;
    found.push(...picked.selection.records.map((record) => ({ for: ref, list: picked.source.collection, ...targetsOf(run, step, picked.selection).get(record), chosen: true })));
  }
  return found.length ? { targets: capped(found), ...cutTargets(found.length) } : {};
}

function unnamedView(targets: Targets): JsonObject {
  const unnamed = [...targets.values()].filter((target) => target.no_name === true).length;
  return unnamed ? { unnamed: interleave(texts.unnamed_targets, [String(unnamed), String(targets.size)]) } : {};
}

function laterView(run: RunState, confirmation: { readonly writes: readonly PendingWrite[] }, count: number): JsonObject {
  const follows = run.plan.steps.some((step) => step.role === "goal" && step.effect === "write" && !runsOnce(run, step.key));
  return follows && confirmation.writes.every((write) => runsOnce(run, write.step)) ? { confirmed_later: interleave(count === limits.singular ? texts.set_confirmed_later_one : texts.set_confirmed_later, [String(count)]) } : {};
}

function shownFiles(value: unknown, found: JsonObject[]): void {
  if (Array.isArray(value)) { for (const entry of value) shownFiles(entry, found); return; }
  if (!isObject(value)) return;
  if (typeof value.file === "string" && typeof value.file_sha256 === "string") { found.push({ file: value.file, bytes: json(value.file_bytes), sha256: value.file_sha256 }); return; }
  for (const entry of Object.values(value)) shownFiles(entry, found);
}

function filesOf(writes: readonly PendingWrite[]): JsonObject {
  const files: JsonObject[] = [];
  for (const write of writes) shownFiles(write.composed.display.body, files);
  return files.length ? { files } : {};
}

function confirmationView(run: RunState, now: number, targets: Targets): JsonObject | undefined {
  const confirmation = run.confirmation;
  if (confirmation === undefined) return undefined;
  const items = run.items ?? [];
  const byStep = new Map<string, PendingWrite[]>();
  for (const write of confirmation.writes) byStep.set(write.step, [...byStep.get(write.step) ?? [], write]);
  const writes = [...byStep.entries()].map(([key, list]) => {
    const step = run.plan.steps.find((candidate) => candidate.key === key);
    const after = list.find((write) => write.after !== undefined)?.after;
    return {
      step: key, operation: step?.operation ?? "", name: step?.name ?? "", requests: list.length,
      ...(after === undefined ? {} : { condition: interleave(texts.conditional, [after]) }),
      shown: list.slice(0, limits.max_shown_writes).map((write) => writeRequest(write, pendingItem(run, write))),
      ...filesOf(list),
      ...(list.length > limits.max_shown_writes ? { shown_count: limits.max_shown_writes, rest: texts.writes_rest } : {}),
      ...(list.some((write) => write.accepted_only === true) ? { starts_work: texts.starts_work } : {}),
    };
  });
  const set = run.plan.set;
  const selection = set === undefined ? undefined : run.selections.get(set.ref);
  const batches = items.some((item) => item.batch !== undefined) ? items.length : 0;
  const lookups = [...run.selections.entries()].filter(([step, held]) => step !== set?.ref && held.read.in_kind !== undefined).map(([step, held]) => ({ step, ...kinView(run, held.read, held) }));
  const batchFacts = [String(batches), String(items[0]?.batch?.records.length ?? 0)];
  const passing = run.on_failure !== undefined;
  const startsWork = confirmation.writes.some((write) => write.accepted_only === true);
  return {
    digest: confirmation.digest,
    ...(passing || confirmation.skip_digest !== undefined ? { on_failure: passing ? skipSays(startsWork) : texts.on_failure_stop } : {}),
    ...(confirmation.skip_digest === undefined ? {} : { skip_failures: { digest: confirmation.skip_digest, says: skipSays(startsWork) + texts.skip_failures_choice, ...(batches > 1 ? { separate_requests: interleave(texts.separate_requests_skip, batchFacts) } : {}) } }),
    expires_in_ms: Math.max(confirmation.expires - now, 0),
    goal: { need: run.request.goal.need.said },
    stated: statedView(run),
    ...filledBy(run, new Set(byStep.keys())),
    ...(run.conversions.length === 0 ? {} : { converted: capped(run.conversions).map((entry) => ({ says: convertedSays(entry), ref: entry.ref, read: entry.read, sent: entry.sent })) }),
    ...lookedUp(run, new Set(byStep.keys())),
    ...(selection === undefined ? {} : {
      set: {
        count: selection.records.length, sent_to: selection.records.length - run.withheld.length, records_read: selection.read.records.length,
        ...laterView(run, confirmation, selection.records.length - run.withheld.length),
        ...conditionsReadAs(run),
        ...unnamedView(targets),
        ...(set?.outer === undefined
          ? { targets: capped(selection.records).map((record, index) => ({ ...(targets.get(record) ?? { name: selection.names[index] ?? "", id: json(selection.identities[index] ?? null) }), ...(origin(run, record) === undefined ? {} : { found_through: origin(run, record)! }), ...(run.withheld.some((entry) => entry.id === selection.identities[index]) ? { withheld: true } : {}) })), ...cutTargets(selection.records.length) }
          : setGroups(selection, items, targets)),
        ...callerScope(run),
        ...kinView(run, selection.read, selection),
        ...(selection.unreadable === undefined ? {} : { unreadable: selection.unreadable.map((entry) => ({ says: unreadableSays(entry), member: entry.member, count: entry.count, example: entry.example })) }),
        ...(selection.gone === undefined ? {} : { gone: { says: goneSays(selection.gone), count: selection.gone.length, records: capped(selection.gone).map((entry) => ({ name: entry.name, id: entry.id, list: entry.list, ...(entry.http_status === undefined ? {} : { http_status: entry.http_status }), ...(entry.error_code === undefined ? {} : { error_code: entry.error_code }) })) } }),
        ...(selection.excluded === undefined ? {} : { excluded: selection.excluded.map((entry) => ({ says: excludedSays(entry), count: entry.names.length, names: capped(entry.names) })) }),
      },
    }),
    ...withheldView(run),
    ...acceptedOutside(run),
    ...(lookups.length ? { in_kind_lookups: lookups } : {}),
    ...(batches > 1 ? { separate_requests: interleave(passing ? texts.separate_requests_skip : texts.separate_requests, batchFacts) } : {}),
    writes,
  };
}

function resultView(run: RunState): JsonObject | undefined {
  const items = run.items ?? [];
  if (items.length !== 1) return undefined;
  const goals = run.plan.steps.filter((step) => step.role === "goal");
  const last = [...goals].reverse().map((step) => items[0]!.steps.get(step.key)).find((result) => result?.result !== undefined);
  return last?.result === undefined ? undefined : json(last.result) as JsonObject;
}

function readView(run: RunState, read: unknown): JsonObject {
  if (!isObject(read)) throw new ApiOperationsError(errors.read_invalid.code, errors.read_invalid.message);
  const { offset, limit } = page(read);
  if (read.confirmation === true && run.confirmation !== undefined) {
    const writes = run.confirmation.writes.slice(offset, offset + limit).map((write) => ({ step: write.step, ...writeRequest(write, pendingItem(run, write)) }));
    return { run_id: run.id, total: run.confirmation.writes.length, offset, writes };
  }
  if (typeof read.step === "string") {
    if (read.records_read !== true && repeatedSteps(run).some((step) => step.key === read.step)) {
      const all = repeatedRecords(run, read.step);
      return { run_id: run.id, step: read.step, total: all.length, offset, records: json(all.slice(offset, offset + limit)), records_say: texts.repeated_say, ...foreign(run, all.slice(offset, offset + limit).map((entry) => entry.record), offset) };
    }
    const selection = run.selections.get(read.step);
    const child = run.childReads.get(read.step);
    const all = read.records_read === true ? child?.records ?? selection?.read.records : undefined;
    const parents = child?.parents ?? selection?.read.parents;
    if (all !== undefined) return { run_id: run.id, step: read.step, records_read: true, total: all.length, offset, ...(parents === undefined ? { records: json(all.slice(offset, offset + limit)) } : { records: json(all.slice(offset, offset + limit).map((record, index) => ({ parent: parents[offset + index] ?? null, record }))), records_say: texts.parents_say }), ...foreign(run, all.slice(offset, offset + limit), offset) };
    if (selection !== undefined) return { run_id: run.id, step: read.step, total: selection.records.length, offset, records: json(selection.records.slice(offset, offset + limit)), ...foreign(run, selection.records.slice(offset, offset + limit), offset) };
    const lookup = run.lookups.get(read.step);
    if (lookup !== undefined) return { run_id: run.id, step: read.step, total: lookup.records.length, offset, list_complete: lookup.complete, records: json(lookup.records.slice(offset, offset + limit)), ...foreign(run, lookup.records.slice(offset, offset + limit), offset) };
    const items = run.items ?? [];
    const held = items.length === 1 ? items[0]!.steps.get(read.step)?.records : undefined;
    if (held !== undefined) return { run_id: run.id, step: read.step, total: held.length, offset, records: json(held.slice(offset, offset + limit)), ...foreign(run, held.slice(offset, offset + limit), offset) };
    const results = items.slice(offset, offset + limit).map((item) => ({ item: item.name, outcome: item.steps.get(read.step as string)?.outcome ?? null, result: json(item.steps.get(read.step as string)?.result ?? null) }));
    return { run_id: run.id, step: read.step, total: items.length, offset, results };
  }
  if (read.items === true) {
    const items = run.items ?? [];
    const targets = setTargets(run);
    return { run_id: run.id, total: items.length, offset, items: items.slice(offset, offset + limit).map((item) => itemView(run, item, targets)) };
  }
  if (read.not_completed === true) {
    const targets = setTargets(run);
    const open = run.discarded !== undefined ? [] : (run.items ?? []).map((item) => unfinished(run, item, targets)).filter((entry): entry is JsonObject => entry !== undefined);
    return { run_id: run.id, total: open.length, offset, not_completed: open.slice(offset, offset + limit) };
  }
  throw new ApiOperationsError(errors.read_invalid.code, errors.read_invalid.message);
}

function readAs(run: RunState, confirmed: boolean): JsonObject {
  const own = run.plan.steps.flatMap((step) => {
    const selection = run.selections.get(step.key);
    if (step.own === undefined || step.own.where.length === 0 || selection === undefined) return [];
    return step.own.where.map((condition) => conditionSays(run, step.own!.source.records, condition) + absentSelected(selection, step.own!.source.records, condition));
  });
  const set = confirmed || run.plan.steps.some((step) => step.role === "goal" && step.effect === "write") ? [] : conditionsReadAs(run).conditions_read_as as string[] | undefined ?? [];
  const sentences = [...own, ...set];
  return sentences.length ? { conditions_read_as: sentences } : {};
}

export function runView(run: RunState, _deps: unknown, now: number, read?: unknown): JsonObject {
  if (read !== undefined) return readView(run, read);
  if (run.discarded !== undefined) return { run_id: run.id, status: run.status, plan_sha256: run.plan.plan_sha256, stop: { reason: run.stop?.reason ?? "", detail: run.stop?.detail ?? "" }, released: run.discarded, record_count: (run.items ?? []).length, ...onceView(run) };
  const items = run.items ?? [];
  const targets = setTargets(run);
  const confirmation = confirmationView(run, now, targets);
  const repeated = repeatedReads(run);
  const nothing = readOnly(run) && run.status === "completed" && run.plan.set !== undefined && items.length === 0 ? { total: 0, read_for: 0, records_listed: 0 } : undefined;
  const result = resultView(run) ?? repeated.result ?? nothing;
  const steps = run.plan.steps.map((step) => {
    const selection = run.selections.get(step.key);
    const lookup = selection === undefined ? run.lookups.get(step.key) : undefined;
    const child = run.childReads.get(step.key);
    return {
      step: step.key, operation: step.operation, name: step.name, role: step.role, effect: step.effect,
      ...(selection === undefined ? {} : { records_read: selection.read.records.length, list_complete: selection.read.complete, selected: selection.records.length, names: capped(selection.names), ...cutNames(selection.names.length), ...unnamedNames(run, step, selection), ...readFacts(selection.read), ...kinView(run, selection.read, selection), ...outsideView(selection) }),
      ...(lookup === undefined ? {} : { records_read: lookup.records.length, list_complete: lookup.complete, ...readFacts(lookup) }),
      ...(child === undefined ? {} : { reads: child.reads, records_read: child.records_read, parents_read: child.parents_read, parents_matched: child.parents_matched }),
    };
  });
  return {
    run_id: run.id, status: run.status, plan_sha256: run.plan.plan_sha256, steps,
    stated: statedView(run),
    ...(run.on_failure === undefined ? {} : { on_failure: skipSays() }),
    ...stageView(run, now),
    ...onceView(run),
    ...(items.length > 1 || run.plan.set !== undefined ? { item_count: items.length, ...(run.confirmation !== undefined && !run.sent ? {} : { items: capped(items).map((item) => itemView(run, item, targets, repeated.per)) }), ...progress(run, items, targets) } : items.length === 1 ? { outcome: itemView(run, items[0]!, targets) } : {}),
    ...(run.questions.length ? { questions: json(run.questions) } : {}),
    ...conditionForms(Object.fromEntries(Object.entries(run.plan.lists).filter(([key]) => run.questions.some((question) => isObject(question.answer_forms.set) && question.answer_forms.set.conditions_in === key)))),
    ...(confirmation === undefined ? {} : { confirmation }),
    ...readAs(run, confirmation !== undefined),
    ...withheldView(run),
    ...(run.stop === undefined ? {} : { stop: { reason: run.stop.reason, detail: worded(run, run.stop.detail), ...(run.stop.facts === undefined ? {} : { facts: run.stop.facts }) } }),
    ...(result === undefined ? {} : { result }),
    ...(run.notes.length ? { notes: [...new Set(run.notes.map((note) => worded(run, note)))] } : {}),
    ...(run.plan.follow_ups.length ? { follow_ups: json(run.plan.follow_ups) } : {}),
  };
}
