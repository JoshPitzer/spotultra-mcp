import { ApiOperationsError } from "../shared/errors.js";
import { isObject, type JsonObject, type JsonValue } from "../shared/json.js";
import { interleave } from "../sources/index.js";
import { runsConfig } from "./config.js";
import type { PendingWrite, RunItem, RunState } from "./types.js";

const { errors, limits, texts } = runsConfig;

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

function itemOutcomes(run: RunState, item: RunItem): JsonObject {
  const outcomes: JsonObject = {};
  const stopped = run.status === "stopped" || run.status === "failed";
  for (const step of run.plan.steps) {
    if (step.role !== "goal") continue;
    const result = item.steps.get(step.key);
    outcomes[step.key] = result?.outcome ?? (stopped ? "not_sent" : "awaiting_confirmation");
  }
  return outcomes;
}

function itemView(run: RunState, item: RunItem): JsonObject {
  const notes = [...item.steps.values()].map((result) => result.note).filter((note): note is string => note !== undefined);
  const tokens = [...item.steps.values()].map((result) => result.handle_tokens).filter((entry) => entry !== undefined);
  const errorsSeen = [...item.steps.entries()].filter(([, result]) => result.error !== undefined).map(([step, result]) => ({ step, http_status: result.http_status ?? null, error: json(result.error) }));
  return {
    item: item.name, outcomes: itemOutcomes(run, item),
    ...(notes.length ? { notes } : {}), ...(tokens.length ? { handle_tokens: json(Object.assign({}, ...tokens)) } : {}), ...(errorsSeen.length ? { errors: errorsSeen } : {}),
  };
}

function writeRequest(write: PendingWrite, item: RunItem | undefined): JsonObject {
  const display = write.composed.display;
  return { item: item?.name ?? "", method: json(display.method), url: json(display.url), ...(display.body === undefined ? {} : { body: json(display.body) }), ...(isObject(display.headers) && Object.keys(display.headers).length ? { headers: json(display.headers) } : {}) };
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
      shown: capped(list).map((write) => writeRequest(write, items.find((item) => item.index === write.item))),
    };
  });
  const set = run.plan.set;
  const selection = set === undefined ? undefined : run.selections.get(set.ref);
  const batches = items.some((item) => item.batch !== undefined) ? items.length : 0;
  return {
    digest: confirmation.digest,
    expires_in_ms: Math.max(confirmation.expires - now, 0),
    goal: { need: run.request.goal.need.said },
    stated: run.plan.inputs.filter((input) => input.said !== undefined).map((input) => ({ ref: input.ref, said: input.said!, binding: json(input.binding ?? null) })),
    ...(selection === undefined ? {} : {
      set: {
        count: selection.records.length, targets: capped(selection.names).map((name, index) => ({ name, id: json(selection.identities[index] ?? null) })),
        ...(selection.excluded === undefined ? {} : { excluded: interleave(texts.requires_excluded, [selection.excluded.member, JSON.stringify(selection.excluded.values)]) + capped(selection.excluded.names).join(texts.list_separator) }),
      },
    }),
    ...(batches > 1 ? { separate_requests: interleave(texts.separate_requests, [String(batches), String(items[0]?.batch?.records.length ?? 0)]) } : {}),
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
    const items = run.items ?? [];
    const writes = run.confirmation.writes.slice(offset, offset + limit).map((write) => ({ step: write.step, ...writeRequest(write, items.find((item) => item.index === write.item)) }));
    return { run_id: run.id, total: run.confirmation.writes.length, offset, writes };
  }
  if (typeof read.step === "string") {
    const selection = run.selections.get(read.step);
    if (selection !== undefined) return { run_id: run.id, step: read.step, total: selection.records.length, offset, records: json(selection.records.slice(offset, offset + limit)) };
    const lookup = run.lookups.get(read.step);
    if (lookup !== undefined) return { run_id: run.id, step: read.step, total: lookup.records.length, offset, list_complete: lookup.complete, records: json(lookup.records.slice(offset, offset + limit)) };
    const items = run.items ?? [];
    const held = items.length === 1 ? items[0]!.steps.get(read.step)?.records : undefined;
    if (held !== undefined) return { run_id: run.id, step: read.step, total: held.length, offset, records: json(held.slice(offset, offset + limit)) };
    const results = items.slice(offset, offset + limit).map((item) => ({ item: item.name, outcome: item.steps.get(read.step as string)?.outcome ?? null, result: json(item.steps.get(read.step as string)?.result ?? null) }));
    return { run_id: run.id, step: read.step, total: items.length, offset, results };
  }
  if (read.items === true) {
    const items = run.items ?? [];
    return { run_id: run.id, total: items.length, offset, items: items.slice(offset, offset + limit).map((item) => itemView(run, item)) };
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
    return {
      step: step.key, operation: step.operation, name: step.name, role: step.role, effect: step.effect,
      ...(selection === undefined ? {} : { records_read: selection.read.records.length, list_complete: selection.read.complete, selected: selection.records.length, names: capped(selection.names) }),
    };
  });
  return {
    run_id: run.id, status: run.status, plan_sha256: run.plan.plan_sha256, steps,
    stated: run.plan.inputs.filter((input) => input.said !== undefined).map((input) => ({ ref: input.ref, said: input.said!, binding: json(input.binding ?? null) })),
    ...(items.length > 1 || run.plan.set !== undefined ? { item_count: items.length, items: capped(items).map((item) => itemView(run, item)) } : items.length === 1 ? { outcome: itemView(run, items[0]!) } : {}),
    ...(run.questions.length ? { questions: json(run.questions) } : {}),
    ...(confirmation === undefined ? {} : { confirmation }),
    ...(run.stop === undefined ? {} : { stop: { reason: run.stop.reason, detail: run.stop.detail } }),
    ...(result === undefined ? {} : { result }),
    ...(run.notes.length ? { notes: [...new Set(run.notes)] } : {}),
    ...(run.plan.follow_ups.length ? { follow_ups: json(run.plan.follow_ups) } : {}),
  };
}
