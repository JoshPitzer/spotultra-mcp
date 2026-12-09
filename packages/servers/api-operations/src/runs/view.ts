import { readView } from "./read.js";
import { absentSelected, bytePage, capped, conditionsReadAs, itemView, json, kinView, outsideView, pageBytes, readOnly, repeatedSteps, sentenceContext, setTargets, skipSays, withheldView, worded } from "./view-common.js";
import { repeatedReads, progress } from "./view-progress.js";
import { confirmationView } from "./view-confirmation.js";
import { usedMembers } from "./target-evidence.js";
import { outcomeOf } from "./progress.js";
import { evidenceMembers, fallbackEvidence } from "./condition-evidence.js";
import { KEYS, catalogConfig, interleave, isObject, shortMember, type JsonObject, type JsonValue } from "@spotultra/server-core";
import { bindings, conditionForms, isChildRow, ownListRef, requestAnswers, roles, type PlanStep } from "../planning/index.js";
import { planningConfig } from "../planning/config.js";
import { runsConfig } from "./config.js";
import { conditionSays } from "./condition-sentences.js";
import { recordIdentity, recordNaming } from "./match.js";
import type { ListRead, RunItem, RunState, Selection } from "./types.js";

const { codes, limits, members, texts } = runsConfig;
const requestNames = planningConfig.answers.request;
const statuses = codes.statuses;
const phases = codes.phases;
const effects = catalogConfig.effects;
const sections = members.sections;
const readNames = planningConfig.arguments.read;

const unnamedSummaries = new WeakMap<Selection, JsonObject>();

function cutNames(total: number): JsonObject {
  return total > limits.max_names ? { names_listed: limits.max_names } : {};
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

function readFacts(read: ListRead): JsonObject {
  return {
    pages_read: read.pages,
    ...(read.duplicates === undefined ? {} : { duplicates_dropped: read.duplicates }),
    ...(read.stop === undefined ? {} : { list_stop: json(read.stop) }),
  };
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

function statedView(run: RunState): JsonObject[] {
  return [
    ...run.plan.inputs.filter((input) => input.answered === true).map((input) => ({ ref: input.ref, binding: json(input.binding?.kind === bindings.set && input.binding.files !== undefined && "files" in input.binding.files
      ? { ...input.binding, files: { count: input.binding.files.files.length } }
      : input.binding ?? null), ...(input.mapped_from === undefined || input.binding?.kind !== bindings.value ? {} : { read_as: interleave(texts.mapped_from, [JSON.stringify(input.binding.value), JSON.stringify(input.mapped_from)]) }) })),
    ...run.plan.steps.flatMap((step) => step.own === undefined ? [] : [{ ref: ownListRef(step.key), binding: json({ kind: bindings.set, step: ownListRef(step.key), where: step.own.where }) }]),
    ...run.chosen.map((entry) => ({ ref: entry.ref, chosen: entry.name })),
  ];
}

function stageView(run: RunState): JsonObject {
  if (!run.sent) return {};
  if (run.status === statuses.needs_answer) return { between_stages: texts.stage_needs_answer };
  if (run.status !== statuses.needs_confirmation || run.confirmation === undefined) return {};
  return { between_stages: texts.stage_needs_confirmation };
}

function waitingOn(run: RunState): JsonObject {
  const flight = run.in_flight;
  if (flight === undefined) return {};
  const item = flight.item;
  return { waiting_on: { step: flight.step, ...(item.name.length ? { item: item.name } : {}), ...(item.identity === undefined ? {} : { id: json(item.identity) }) } };
}

function resultView(run: RunState): JsonObject | undefined {
  const items = run.items ?? [];
  if (items.length !== 1) return undefined;
  const goals = run.plan.steps.filter((step) => step.role === roles.goal);
  const last = [...goals].reverse().map((step) => items[0]!.steps.get(step.key)).find((result) => result?.result !== undefined);
  return last?.result === undefined ? undefined : json(last.result) as JsonObject;
}

function readAs(run: RunState, confirmed: boolean): JsonObject {
  const own = run.plan.steps.flatMap((step) => {
    const selection = run.selections.get(step.key);
    if (step.own === undefined) return [];
    const records = step.own.source[KEYS.records];
    return step.own.where.map((condition) => conditionSays(sentenceContext(run), records, condition) + (selection === undefined ? "" : absentSelected(selection, records, condition)));
  });
  const set = confirmed || run.plan.steps.some((step) => step.role === roles.goal && step.effect === effects.write) ? [] : conditionsReadAs(run).conditions_read_as as string[] | undefined ?? [];
  const sentences = [...own, ...set];
  return sentences.length ? { conditions_read_as: sentences } : {};
}

function expandWith(run: Pick<RunState, "plan" | "request">): JsonObject {
  return { tool: texts.expand_with.tool, request: { [requestNames.goal]: run.request.goal as unknown as JsonValue, [requestNames.answers]: requestAnswers(run.request.answers) }, plan_sha256: run.plan.plan_sha256, says: texts.expand_with.says };
}

export function runCatalogView(run: Pick<RunState, "plan" | "questions" | "request">): JsonObject {
  const lists = Object.fromEntries(Object.entries(run.plan.lists).filter(([key]) => run.questions.some((question) => isObject(question.answer_forms.set) && question.answer_forms.set.conditions_in === key)));
  const children = Object.values(lists).some((list) => Array.isArray(list.conditions) && list.conditions.some((row) => isObject(row) && isChildRow(row)));
  return { ...conditionForms(lists), ...(children ? { expand_with: expandWith(run) } : {}) };
}

export function goalResults(run: RunState): JsonObject {
  if (run.status !== statuses.completed || !readOnly(run) || run.fileRun !== undefined || run.plan.set === undefined && !run.plan.sets) return {};
  const listed = new Set(repeatedSteps(run).map((step) => step.key));
  const pages = run.plan.steps.filter((step) => step.role === roles.goal && step.effect === effects.read && !listed.has(step.key)).map((step) => {
    const { run_id: _id, ...page } = readView(run, { [readNames.step]: step.key });
    return page;
  });
  return pages.length ? { [sections.goal_results]: pages } : {};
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
      return [{ id: source === undefined ? null : json(recordIdentity(record, source) ?? null), ...(matched === undefined ? {} : { matched_in: matched.map((entry) => ({ ...entry, records: [...entry.records] })) }), ...(fallback.length ? { coalesce: fallback } : {}) }];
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
    ...runCatalogView(run),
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
