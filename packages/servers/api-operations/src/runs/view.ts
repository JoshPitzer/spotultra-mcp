import { ApiOperationsError } from "../shared/errors.js";
import { isObject, type JsonObject, type JsonValue } from "../shared/json.js";
import { excludesValues, fragmentSays } from "../planning/index.js";
import { interleave, isArrayMember, shortMember } from "../sources/index.js";
import { runsConfig } from "./config.js";
import { kinComplete, recordShow } from "./match.js";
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
    return entry === undefined ? [] : [{ ref: input.ref, value: entry.value, returned_by: binding.step, operation: producer?.operation ?? "", name: producer?.name ?? "" }];
  });
  return filled.length ? { filled_by_earlier_steps: filled } : {};
}

function statedView(run: RunState): JsonObject[] {
  return [
    ...run.plan.inputs.filter((input) => input.said !== undefined).map((input) => ({ ref: input.ref, said: input.said!, binding: json(input.binding ?? null) })),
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

function itemView(run: RunState, item: RunItem): JsonObject {
  const notes = [...item.steps.values()].map((result) => result.note).filter((note): note is string => note !== undefined);
  const tokens = [...item.steps.values()].map((result) => result.handle_tokens).filter((entry) => entry !== undefined);
  const errorsSeen = [...item.steps.entries()].filter(([, result]) => result.error !== undefined).map(([step, result]) => ({ step, http_status: result.http_status ?? null, error: json(result.error) }));
  return {
    item: item.name, outcomes: itemOutcomes(run, item), ...returnedView(item),
    ...(notes.length ? { notes } : {}), ...(tokens.length ? { handle_tokens: json(Object.assign({}, ...tokens)) } : {}), ...(errorsSeen.length ? { errors: errorsSeen } : {}),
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

function unfinished(run: RunState, item: RunItem): JsonObject | undefined {
  const outcomes = itemOutcomes(run, item);
  const state = recordState(outcomes);
  if (settled(state)) return undefined;
  const notes = [...new Set([...item.steps.values()].map((result) => result.note).filter((note): note is string => note !== undefined))];
  const failures = reasons(item);
  return { item: item.name, state, outcomes, ...(notes.length ? { notes } : {}), ...(failures.length ? { failures } : {}) };
}

function progress(run: RunState, items: readonly RunItem[]): JsonObject {
  if (run.confirmation !== undefined && !run.sent) return {};
  const records: Record<string, number> = {};
  const steps: Record<string, Record<string, number>> = {};
  const open: JsonObject[] = [];
  for (const item of items) {
    const outcomes = itemOutcomes(run, item);
    tally(records, recordState(outcomes));
    for (const [step, outcome] of Object.entries(outcomes)) tally(steps[step] ??= {}, String(outcome));
    const entry = unfinished(run, item);
    if (entry !== undefined) open.push(entry);
  }
  return { counts: { records, steps }, ...(open.length ? { not_completed_count: open.length, not_completed: capped(open) } : {}) };
}

function skipSays(): string {
  return interleave(texts.on_failure_skip, [String(limits.skip_failures.max_consecutive)]);
}

function writeRequest(write: PendingWrite, item: RunItem | undefined): JsonObject {
  const display = write.composed.display;
  return { item: item?.name ?? "", method: json(display.method), url: json(display.url), ...(display.body === undefined ? {} : { body: json(display.body) }), ...(isObject(display.headers) && Object.keys(display.headers).length ? { headers: json(display.headers) } : {}) };
}

function setGroups(run: RunState, selection: Selection, items: readonly RunItem[]): JsonObject {
  const step = run.plan.steps.find((candidate) => candidate.key === run.plan.set?.ref);
  const records = step?.source?.records;
  const groups = new Map<unknown, { name: string; id: JsonValue; targets: JsonObject[] }>();
  for (const item of items) {
    const owner = item.outer;
    if (owner === undefined) continue;
    const group = groups.get(owner.record) ?? { name: owner.name, id: owner.identity, targets: [] };
    groups.set(owner.record, group);
    group.targets.push({
      name: selection.names[item.index] ?? "", id: json(item.identity ?? null),
      ...(records === undefined ? {} : { show: recordShow(item.record, records, step?.list?.show ?? []) }),
      ...(item.withheld === undefined ? {} : { withheld: true }),
    });
  }
  return { group_count: groups.size, groups: capped([...groups.values()]).map((group) => ({ name: group.name, id: group.id, count: group.targets.length, targets: capped(group.targets) })) };
}

function callerScope(run: RunState): JsonObject {
  const set = run.plan.set;
  const scoped = run.plan.steps.some((step) => (step.key === set?.ref || step.key === set?.outer) && step.source?.scope === "caller");
  return scoped ? { scope: texts.caller_scope.trim() } : {};
}

function conditionsReadAs(run: RunState): JsonObject {
  const set = run.plan.set;
  const binding = run.plan.inputs.find((input) => input.ref === set?.ref)?.binding;
  const records = run.plan.steps.find((step) => step.key === set?.ref)?.source?.records;
  if (binding?.kind !== "set" || records === undefined) return {};
  const sentences = binding.where.flatMap((condition) => {
    const alternatives = condition.alternatives;
    const member = shortMember(records, condition.member);
    const array = isArrayMember(member);
    const fragment = fragmentSays(condition);
    if (fragment !== undefined) return [interleave(array ? texts.condition_fragment_array : texts.condition_fragment, [member, fragment])];
    if (alternatives === undefined) return [];
    const parts = excludesValues(alternatives.operator) ? array ? texts.condition_none_of_array : texts.condition_none_of : array ? texts.condition_any_of_array : texts.condition_any_of;
    const values = alternatives.of.map((alternative) => alternative.resource_step === undefined ? fragmentSays(alternative) ?? JSON.stringify(alternative.value ?? null) : run.selections.get(alternative.resource_step)?.names[0] ?? JSON.stringify(alternative.match ?? null));
    return [interleave(parts, [member, values.join(texts.list_separator)])];
  });
  return sentences.length ? { conditions_read_as: sentences } : {};
}

function confirmationView(run: RunState, now: number): JsonObject | undefined {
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
      shown: capped(list).map((write) => writeRequest(write, pendingItem(run, write))),
    };
  });
  const set = run.plan.set;
  const selection = set === undefined ? undefined : run.selections.get(set.ref);
  const batches = items.some((item) => item.batch !== undefined) ? items.length : 0;
  const lookups = [...run.selections.entries()].filter(([step, held]) => step !== set?.ref && held.read.in_kind !== undefined).map(([step, held]) => ({ step, ...kinView(run, held.read, held) }));
  const batchFacts = [String(batches), String(items[0]?.batch?.records.length ?? 0)];
  const passing = run.on_failure !== undefined;
  return {
    digest: confirmation.digest,
    ...(passing || confirmation.skip_digest !== undefined ? { on_failure: passing ? skipSays() : texts.on_failure_stop } : {}),
    ...(confirmation.skip_digest === undefined ? {} : { skip_failures: { digest: confirmation.skip_digest, says: skipSays() + texts.skip_failures_choice, ...(batches > 1 ? { separate_requests: interleave(texts.separate_requests_skip, batchFacts) } : {}) } }),
    expires_in_ms: Math.max(confirmation.expires - now, 0),
    goal: { need: run.request.goal.need.said },
    stated: statedView(run),
    ...filledBy(run, new Set(byStep.keys())),
    ...(selection === undefined ? {} : {
      set: {
        count: selection.records.length, sent_to: selection.records.length - run.withheld.length, records_read: selection.read.records.length,
        ...conditionsReadAs(run),
        ...(set?.outer === undefined
          ? { targets: capped(selection.names).map((name, index) => ({ name, id: json(selection.identities[index] ?? null), ...(origin(run, selection.records[index]) === undefined ? {} : { found_through: origin(run, selection.records[index])! }), ...(run.withheld.some((entry) => entry.id === selection.identities[index]) ? { withheld: true } : {}) })) }
          : setGroups(run, selection, items)),
        ...callerScope(run),
        ...kinView(run, selection.read, selection),
        ...(selection.excluded === undefined ? {} : { excluded: interleave(texts.requires_excluded, [selection.excluded.member, JSON.stringify(selection.excluded.values)]) + capped(selection.excluded.names).join(texts.list_separator) }),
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
    const selection = run.selections.get(read.step);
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
    return { run_id: run.id, total: items.length, offset, items: items.slice(offset, offset + limit).map((item) => itemView(run, item)) };
  }
  if (read.not_completed === true) {
    const open = (run.items ?? []).map((item) => unfinished(run, item)).filter((entry): entry is JsonObject => entry !== undefined);
    return { run_id: run.id, total: open.length, offset, not_completed: open.slice(offset, offset + limit) };
  }
  throw new ApiOperationsError(errors.read_invalid.code, errors.read_invalid.message);
}

export function runView(run: RunState, _deps: unknown, now: number, read?: unknown): JsonObject {
  if (read !== undefined) return readView(run, read);
  const items = run.items ?? [];
  const confirmation = confirmationView(run, now);
  const result = resultView(run);
  const steps = run.plan.steps.map((step) => {
    const selection = run.selections.get(step.key);
    const lookup = selection === undefined ? run.lookups.get(step.key) : undefined;
    return {
      step: step.key, operation: step.operation, name: step.name, role: step.role, effect: step.effect,
      ...(selection === undefined ? {} : { records_read: selection.read.records.length, list_complete: selection.read.complete, selected: selection.records.length, names: capped(selection.names), ...readFacts(selection.read), ...kinView(run, selection.read, selection), ...outsideView(selection) }),
      ...(lookup === undefined ? {} : { records_read: lookup.records.length, list_complete: lookup.complete, ...readFacts(lookup) }),
    };
  });
  return {
    run_id: run.id, status: run.status, plan_sha256: run.plan.plan_sha256, steps,
    stated: statedView(run),
    ...(run.on_failure === undefined ? {} : { on_failure: skipSays() }),
    ...stageView(run, now),
    ...onceView(run),
    ...(items.length > 1 || run.plan.set !== undefined ? { item_count: items.length, items: capped(items).map((item) => itemView(run, item)), ...progress(run, items) } : items.length === 1 ? { outcome: itemView(run, items[0]!) } : {}),
    ...(run.questions.length ? { questions: json(run.questions) } : {}),
    ...(confirmation === undefined ? {} : { confirmation }),
    ...withheldView(run),
    ...(run.stop === undefined ? {} : { stop: { reason: run.stop.reason, detail: run.stop.detail, ...(run.stop.facts === undefined ? {} : { facts: run.stop.facts }) } }),
    ...(result === undefined ? {} : { result }),
    ...(run.notes.length ? { notes: [...new Set(run.notes)] } : {}),
    ...(run.plan.follow_ups.length ? { follow_ups: json(run.plan.follow_ups) } : {}),
  };
}
