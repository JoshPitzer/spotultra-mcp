import { runReadMembers, runRequestMembers } from "../protocol/runs.js";
import type { RunView } from "./state.js";
import { ApiOperationsError, isObject, type JsonObject, type JsonValue } from "@spotultra/server-core";
import { itemOutcomes, recordState, settled } from "./progress.js";
import { heldList, listKeys, ownListStep, recordOrigin, runsOnce, selectionRefs } from "./run-facts.js";
import { targetsOf } from "./target-evidence.js";
import { runsConfig } from "./config.js";
import { bytePage, itemView, json, origin, pageBytes, pendingItem, repeatedSteps, reviewedRecordRequest, reviewedRequest, setTargets, unfinished, writeRequest } from "./view-common.js";

const { errors, limits, members, texts } = runsConfig;
const sections = members.sections;
const keys = members.table_keys;
const readNames = runReadMembers;

function page(read: JsonObject): { offset: number; limit: number } {
  const offset = Number.isSafeInteger(read[readNames.offset]) && (read[readNames.offset] as number) >= 0 ? read[readNames.offset] as number : 0;
  const requested = Number.isSafeInteger(read[readNames.limit]) && (read[readNames.limit] as number) > 0 ? read[readNames.limit] as number : limits.read_default_limit;
  return { offset, limit: Math.min(requested, limits.read_max_limit) };
}

function foreign(run: RunView, records: readonly unknown[], offset: number): JsonObject {
  const found = records.map((record, index) => ({ index: offset + index, held: recordOrigin(run, record) })).filter((entry) => entry.held !== undefined);
  return found.length ? { [sections.in_kind_only]: found.map((entry) => ({ [sections.index]: entry.index, [sections.found_through]: entry.held!.operation, [sections.record]: json(entry.held!.record) })) } : {};
}

function repeatedRecords(run: RunView, step: string, offset: number, limit: number): { total: number; rows: { parent: JsonObject; record: unknown }[] } {
  const rows: { parent: JsonObject; record: unknown }[] = [];
  let total = 0;
  for (const item of run.items ?? []) {
    const records = heldList(run, item, step)?.records ?? [];
    const start = Math.max(offset - total, 0);
    const count = limit - rows.length;
    if (count > 0) {
      for (const record of records.slice(start, start + count)) rows.push({ parent: { [sections.name]: item.name, [keys.id]: item.identity ?? null }, record });
    }
    total += records.length;
  }
  return { total, rows };
}

function recordTargetPage(run: RunView, offset: number, limit: number): JsonObject {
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
        ...(run.plan.sets || run.plan.set?.collections ? { [sections.set]: ref } : {}),
        ...(targets.get(record) ?? { [sections.name]: selection.names[at] ?? "", [keys.id]: selection.identities[at] ?? null }),
        ...(item === undefined || item.withheld !== undefined ? { [sections.withheld]: true } : { [sections.request_item]: item.index }),
        ...(item?.outer === undefined ? {} : { [sections.parent]: { [sections.name]: item.outer.name, [keys.id]: item.outer.identity } }),
        ...(proof === undefined ? {} : { [sections.outside_list]: json(proof) }),
        ...(provenance === undefined ? {} : { [sections.found_through]: provenance }),
      });
    }
    total += selection.records.length;
  }
  return filePage(run, offset, total, sections.targets, rows);
}

function recordEvidencePage(run: RunView, offset: number, limit: number): JsonObject {
  const entries: JsonObject[] = [];
  let total = 0;
  const append = (step: string, key: string, facts: readonly unknown[]): void => {
    const start = Math.max(offset - total, 0);
    const count = limit - entries.length;
    if (count > 0) for (const fact of facts.slice(start, start + count)) entries.push({ [keys.step]: step, [key]: json(fact) });
    total += facts.length;
  };
  for (const [step, selection] of run.selections) {
    append(step, sections.in_kind, selection.read.in_kind ?? []);
    append(step, sections.outside_list, selection.outside_list ?? []);
  }
  return filePage(run, offset, total, sections.evidence, entries);
}

function filePage(run: RunView, offset: number, total: number, key: string, entries: readonly JsonObject[], fields: JsonObject = {}): JsonObject {
  const shown = bytePage(entries, pageBytes(run));
  return { [runRequestMembers.run_id]: run.id, ...fields, [sections.total]: total, [readNames.offset]: offset, [key]: shown, ...nextOffset(offset, shown.length, total) };
}

function nextOffset(offset: number, returned: number, total: number): JsonObject {
  const next = offset + returned;
  return next < total ? { [sections.next_offset]: next } : {};
}

export function readView(run: RunView, read: unknown): JsonObject {
  if (!isObject(read)) throw new ApiOperationsError(errors.read_invalid.code, errors.read_invalid.message);
  const { offset, limit } = page(read);
  if (read[readNames.choices] === true) {
    const question = run.questions.find((entry) => typeof entry.facts?.records_read === "number");
    if (question === undefined) throw new ApiOperationsError(errors.read_invalid.code, errors.read_invalid.message);
    return { [runRequestMembers.run_id]: run.id, [keys.ref]: question.ref, [sections.total]: question.facts!.candidate_count ?? 0, [sections.candidates]: question.facts!.candidates ?? [] };
  }
  const readStep = read[readNames.step];
  if (read[readNames.evidence] === true && run.recordRun !== undefined) return recordEvidencePage(run, offset, limit);
  if (read[readNames.targets] === true && run.recordRun !== undefined) return recordTargetPage(run, offset, limit);
  if (read[readNames.confirmation] === true && run.confirmation !== undefined) {
    const reviewed = run.confirmation.reviewed;
    if (reviewed !== undefined) return filePage(run, offset, reviewed.length, sections.writes, reviewed.slice(offset, offset + limit).map((write) => run.recordRun === undefined ? reviewedRequest(run, write) : { [keys.step]: write.step, ...reviewedRecordRequest(run, write, true) }));
    const writes = run.confirmation.writes.slice(offset, offset + limit).map((write) => ({ [keys.step]: write.step, ...writeRequest(write, pendingItem(run, write)) }));
    return { [runRequestMembers.run_id]: run.id, [sections.total]: run.confirmation.writes.length, [readNames.offset]: offset, [sections.writes]: writes, ...nextOffset(offset, writes.length, run.confirmation.writes.length) };
  }
  if (typeof readStep === "string") {
    const goalStep = ownListStep(run, readStep);
    if (read[readNames.records_read] !== true && repeatedSteps(run).some((step) => step.key === goalStep && (goalStep !== readStep || listKeys(step).includes(readStep)))) {
      const { total, rows } = repeatedRecords(run, readStep, offset, limit);
      if (run.recordRun !== undefined) {
        const result = filePage(run, offset, total, sections.records, rows as unknown as JsonObject[], { [keys.step]: readStep, [sections.records_say]: texts.repeated_say });
        return { ...result, ...foreign(run, rows.slice(0, (result[sections.records] as JsonValue[]).length).map((entry) => entry.record), offset) };
      }
      return { [runRequestMembers.run_id]: run.id, [keys.step]: readStep, [sections.total]: total, [readNames.offset]: offset, [sections.records]: json(rows), [sections.records_say]: texts.repeated_say, ...nextOffset(offset, rows.length, total), ...foreign(run, rows.map((entry) => entry.record), offset) };
    }
    const selection = run.selections.get(readStep);
    const child = run.childReads.get(readStep);
    const all = read[readNames.records_read] === true ? child?.records ?? selection?.read.records : undefined;
    const parents = child?.parents ?? selection?.read.parents;
    if (run.recordRun !== undefined && (all !== undefined || selection !== undefined)) {
      const records = all ?? selection!.records;
      const slice = records.slice(offset, offset + limit);
      const rows = all === undefined || parents === undefined ? slice : slice.map((record, index) => ({ [sections.parent]: parents[offset + index] ?? null, [sections.record]: record }));
      const result = filePage(run, offset, records.length, sections.records, rows as unknown as JsonObject[], {
        [keys.step]: readStep, ...(all === undefined ? {} : { [readNames.records_read]: true, ...(parents === undefined ? {} : { [sections.records_say]: texts.parents_say }) }),
      });
      return { ...result, ...foreign(run, slice.slice(0, (result[sections.records] as JsonValue[]).length), offset) };
    }
    if (run.fileRun !== undefined && readStep === run.plan.set?.ref && selection !== undefined) {
      const rows = all ?? selection.records;
      return filePage(run, offset, rows.length, sections.records, rows.slice(offset, offset + limit) as JsonObject[], { [keys.step]: readStep, ...(all === undefined ? {} : { [readNames.records_read]: true }) });
    }
    if (all !== undefined) return { [runRequestMembers.run_id]: run.id, [keys.step]: readStep, [readNames.records_read]: true, [sections.total]: all.length, [readNames.offset]: offset, ...(parents === undefined ? { [sections.records]: json(all.slice(offset, offset + limit)) } : { [sections.records]: json(all.slice(offset, offset + limit).map((record, index) => ({ [sections.parent]: parents[offset + index] ?? null, [sections.record]: record }))), [sections.records_say]: texts.parents_say }), ...nextOffset(offset, all.slice(offset, offset + limit).length, all.length), ...foreign(run, all.slice(offset, offset + limit), offset) };
    if (selection !== undefined) return { [runRequestMembers.run_id]: run.id, [keys.step]: readStep, [sections.total]: selection.records.length, [readNames.offset]: offset, [sections.records]: json(selection.records.slice(offset, offset + limit)), ...nextOffset(offset, selection.records.slice(offset, offset + limit).length, selection.records.length), ...foreign(run, selection.records.slice(offset, offset + limit), offset) };
    const lookup = run.lookups.get(readStep);
    if (lookup !== undefined && run.recordRun !== undefined) {
      const slice = lookup.records.slice(offset, offset + limit);
      const result = filePage(run, offset, lookup.records.length, sections.records, slice as JsonObject[], { [keys.step]: readStep, [sections.list_complete]: lookup.complete });
      return { ...result, ...foreign(run, slice.slice(0, (result[sections.records] as JsonValue[]).length), offset) };
    }
    if (lookup !== undefined) return { [runRequestMembers.run_id]: run.id, [keys.step]: readStep, [sections.total]: lookup.records.length, [readNames.offset]: offset, [sections.list_complete]: lookup.complete, [sections.records]: json(lookup.records.slice(offset, offset + limit)), ...nextOffset(offset, lookup.records.slice(offset, offset + limit).length, lookup.records.length), ...foreign(run, lookup.records.slice(offset, offset + limit), offset) };
    const scope = run.plan.sets && run.plan.steps.find((step) => step.key === goalStep)?.repeat;
    const once = runsOnce(run, goalStep);
    const items = once ? run.once === undefined ? [] : [run.once] : scope ? (run.items ?? []).filter((item) => item.setRef === scope) : run.items ?? [];
    const held = items.length === 1 ? heldList(run, items[0]!, readStep) : undefined;
    if (held !== undefined) {
      const slice = held.records.slice(offset, offset + limit);
      return { [runRequestMembers.run_id]: run.id, [keys.step]: readStep, [sections.total]: held.returned ? held.records.length : null, [readNames.offset]: offset, ...(held.complete || goalStep === readStep ? {} : { [sections.list_complete]: false }), [sections.records]: json(slice), ...nextOffset(offset, slice.length, held.records.length), ...foreign(run, slice, offset) };
    }
    const results = items.slice(offset, offset + limit).map((item) => ({ ...(once ? {} : { [keys.item]: item.name }), [sections.outcome]: item.steps.get(readStep)?.outcome ?? null, [sections.run_result]: json(item.steps.get(readStep)?.result ?? null) }));
    if (run.fileRun !== undefined || run.recordRun !== undefined) return filePage(run, offset, items.length, sections.results, results, { [keys.step]: readStep });
    return { [runRequestMembers.run_id]: run.id, [keys.step]: readStep, [sections.total]: items.length, [readNames.offset]: offset, [sections.results]: results, ...nextOffset(offset, results.length, items.length) };
  }
  if (read[readNames.items] === true) {
    const items = run.items ?? [];
    const targets = setTargets(run);
    const shown = items.slice(offset, offset + limit).map((item) => itemView(run, item, targets));
    if (run.fileRun !== undefined || run.recordRun !== undefined) return filePage(run, offset, items.length, sections.items, shown);
    return { [runRequestMembers.run_id]: run.id, [sections.total]: items.length, [readNames.offset]: offset, [sections.items]: shown };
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
    return { [runRequestMembers.run_id]: run.id, [sections.total]: open.length, [readNames.offset]: offset, [sections.not_completed]: open.slice(offset, offset + limit) };
  }
  throw new ApiOperationsError(errors.read_invalid.code, errors.read_invalid.message);
}
