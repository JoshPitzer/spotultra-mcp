import { runReadMembers, runRequestMembers } from "../protocol/runs.js";
import { ReplyForms, listsView, operationNotes, roles, setLists, table, tableOf, type Question } from "../planning/execution-contract.js";
import type { RunView } from "./state.js";
import { multiStepGoal, runProjection } from "./projection.js";
import { readView } from "./read.js";
import { bytePage, capped, itemView, json, ownReadAs, pageBytes, readOnly, repeatedSteps, returnedEntries, setReadAs, setTargets, withheldView, worded } from "./view-common.js";
import { progress } from "./view-progress.js";
import { confirmationView, lookedUp, stepTarget } from "./view-confirmation.js";
import { itemOutcomes, outcomeOf } from "./progress.js";
import { ended } from "./codes.js";
import { heldList, listKeys } from "./run-facts.js";
import { catalogConfig, executionConfig, isObject, type JsonObject, type JsonValue } from "@spotultra/server-core";
import { runsConfig } from "./config.js";
import { conditionsView } from "./condition-sentences.js";
import type { RunState } from "./types.js";

const { codes, limits, members } = runsConfig;
const statuses = codes.statuses;
const phases = codes.phases;
const effects = catalogConfig.effects;
const sections = members.sections;
const columns = members.tables;
const keys = members.table_keys;
const readNames = runReadMembers;

function onceView(run: RunView): JsonObject {
  const once = run.plan.set?.once ?? [];
  return tableOf(sections.once, once.map((key) => {
    const result = run.once?.steps.get(key);
    return {
      [keys.step]: key, [sections.outcome]: outcomeOf(run, run.once, key),
      ...(result?.http_status === undefined ? {} : { [members.error.http_status]: result.http_status }), ...(result?.error === undefined ? {} : { [sections.error]: json(result.error) }), ...(result?.note === undefined ? {} : { [sections.note]: result.note }),
      ...(result?.returned === undefined ? {} : { [sections.returned]: returnedEntries(result.returned) }),
    };
  }), columns.once, keys.step);
}

function readAs(run: RunView): JsonObject {
  const set = readOnly(run) ? setReadAs(run) : [];
  return conditionsView([...ownReadAs(run), ...set]);
}

export function runCatalogView(run: { readonly plan: RunState["plan"]; readonly questions: readonly Question[] }, forms: ReplyForms): JsonObject {
  const offered = new Set(run.questions.flatMap(setLists));
  return listsView(Object.fromEntries(Object.entries(run.plan.lists).filter(([key]) => offered.has(key))), undefined, forms);
}

function candidatesView(questions: readonly Question[]): JsonObject {
  const shown = questions.flatMap((question) => {
    const facts = question.facts;
    const candidates = Array.isArray(facts?.candidates) ? facts.candidates.filter(isObject).slice(0, limits.candidate_preview_size) : [];
    const listed = table(candidates, columns.candidates, keys.token);
    return listed === undefined ? [] : [[question.ref, { [sections.records_read]: facts?.records_read ?? null, ...listed }] as const];
  });
  return shown.length ? { [sections.candidates]: Object.fromEntries(shown) } : {};
}

function questionsView(run: RunView, forms: ReplyForms): JsonObject {
  if (!run.questions.length) return {};
  const questions = forms.questions(run.questions);
  const lists = runCatalogView(run, forms);
  return { ...questions, ...forms.toJson(), ...lists, ...candidatesView(run.questions) };
}

function errorView(run: RunView): JsonObject {
  const stop = run.stop;
  if (stop === undefined) return {};
  return { [sections.error]: { [members.error.code]: stop.reason, ...(run.status === statuses.needs_answer ? {} : { [members.error.message]: worded(run, stop.detail) }) } };
}

function singleOutcome(outcomes: JsonValue | undefined): JsonValue {
  const entries = isObject(outcomes) ? Object.values(outcomes) : [];
  return entries.length === 1 ? entries[0]! : outcomes ?? null;
}

function itemRow(view: JsonObject): JsonObject {
  const { [sections.outcomes]: outcomes, ...rest } = view;
  return { ...rest, [sections.outcome]: singleOutcome(outcomes) };
}

function outcomeShown(run: RunView, view: JsonObject): boolean {
  const { [sections.outcomes]: outcomes, ...rest } = view;
  const plain: readonly string[] = columns.items;
  if (Object.keys(rest).some((key) => !plain.includes(key))) return true;
  return Object.entries(isObject(outcomes) ? outcomes : {}).some(([step, outcome]) => outcome !== run.status && outcome !== outcomeOf(run, undefined, step));
}

function itemsView(run: RunView, targets: ReturnType<typeof setTargets>, repeated: ReturnType<typeof runProjection>["repeated"]): JsonObject {
  const items = run.items ?? [];
  if (items.length > 1 || run.plan.set !== undefined) {
    const listed = repeated.rows ?? capped(items);
    const shown = listed.map((item) => itemRow(itemView(run, item, targets, repeated.per)));
    const paged = run.fileRun === undefined && run.recordRun === undefined ? shown : bytePage(shown, pageBytes(run));
    return { [sections.item_count]: items.length, ...(run.confirmation !== undefined && !run.sent ? {} : tableOf(sections.items, paged, columns.items, keys.id)), ...progress(run, items, targets, new Set(listed.slice(0, paged.length))) };
  }
  if (items.length !== 1) return {};
  const whole = itemView(run, items[0]!, targets);
  const { [sections.outcomes]: _outcomes, ...rest } = whole;
  const view = stepsShown(run) ? rest : whole;
  return outcomeShown(run, view) ? { [sections.outcome]: view } : {};
}

function stepsShown(run: RunView): boolean {
  return multiStepGoal(run) && (run.confirmation === undefined || run.sent);
}

function stepsView(run: RunView): JsonObject {
  if (!stepsShown(run)) return {};
  const item = run.items![0]!;
  const rows = Object.entries(itemOutcomes(run, item)).map(([key, outcome]) => ({
    [keys.step]: key, [sections.operation]: run.plan.steps.find((step) => step.key === key)?.operation ?? null,
    ...stepTarget(run, key), [members.error.http_status]: item.steps.get(key)?.http_status ?? null, [sections.outcome]: outcome,
  }));
  return tableOf(sections.steps, rows, columns.steps, keys.step);
}

function followUps(run: RunView): JsonObject {
  return tableOf(sections.follow_ups, run.plan.follow_ups.map((entry) => ({ [keys.step]: entry.step, [sections.operation]: entry.result_operation })), columns.follow_ups, keys.step);
}

export function goalResults(run: RunView): JsonObject {
  if (run.status !== statuses.completed || !readOnly(run) || run.fileRun !== undefined || run.plan.set === undefined) return {};
  const listed = new Set(repeatedSteps(run).map((step) => step.key));
  const { single } = runProjection(run);
  const pages = run.plan.steps.filter((step) => step.role === roles.goal && step.effect === effects.read && !listed.has(step.key) && step.key !== single).map((step) => [step.key, recordsPage(run, step.key)] as const);
  return pages.length ? { [sections.goal_results]: Object.fromEntries(pages) } : {};
}

function recordsPage(run: RunView, key: string): JsonObject {
  const page = readView(run, { [readNames.step]: key });
  return {
    [sections.total]: page[sections.total] ?? null, [sections.records]: page[sections.records] ?? page[sections.results] ?? [],
    ...(page[sections.next_offset] === undefined ? {} : { [sections.next_offset]: page[sections.next_offset]! }),
    ...(page[sections.list_complete] === false ? { [sections.list_complete]: false } : {}),
  };
}

function returnedRecord(document: Readonly<Record<string, unknown>> | undefined): JsonObject | undefined {
  const response = isObject(document?.[sections.response]) ? document[sections.response] as JsonObject : {};
  const data = response[sections.data] ?? null;
  const truncated = response[sections.truncated] === true;
  const file = document?.[sections.download] === undefined || data !== null && !truncated ? {} : { [sections.download]: json(document[sections.download]) };
  const rest = document?.[sections.next_step] === undefined ? {} : { [sections.result]: json(document[sections.result]), [sections.items]: json(document[sections.items]), [sections.truncated]: json(document[sections.truncated]), [sections.next_step]: json(document[sections.next_step]) };
  const shown = { ...(data === null ? {} : { [sections.total]: limits.singular, [sections.records]: [data] }), ...(truncated ? { [sections.truncated]: true } : {}), ...file, ...rest };
  return Object.keys(shown).length ? shown : undefined;
}

function stepResults(run: RunView): JsonObject {
  if (!multiStepGoal(run) || !ended.includes(run.status)) return {};
  const item = run.items![0]!;
  const results = run.plan.steps.filter((step) => step.role === roles.goal && item.steps.get(step.key)?.outcome === executionConfig.invoke.statuses.completed).flatMap((step) => listKeys(step).flatMap((key) => {
    const shown = heldList(run, item, key) === undefined ? returnedRecord(item.steps.get(step.key)?.result) : recordsPage(run, key);
    return shown === undefined ? [] : [[key, shown] as const];
  }));
  return results.length ? { [sections.goal_results]: Object.fromEntries(results) } : {};
}

function readTargets(run: RunView): JsonObject {
  if (run.status !== statuses.completed || !readOnly(run) || multiStepGoal(run)) return {};
  return lookedUp(run, new Set(run.plan.steps.filter((step) => step.role === roles.goal).map((step) => step.key)));
}

export function runningView(run: RunView): JsonObject {
  const items = run.items ?? [];
  const { [sections.counts]: counts } = progress(run, items, setTargets(run), new Set());
  return { [runRequestMembers.run_id]: run.id, ...(items.length > 1 || run.plan.set !== undefined ? { [sections.item_count]: items.length } : {}), ...(counts === undefined ? {} : { [sections.counts]: counts }), ...readAs(run) };
}

function notesView(run: RunView): JsonObject {
  const operations = run.sent ? [] : operationNotes(run.plan);
  const noted = run.fileRun === undefined && run.recordRun === undefined ? run.notes : capped(run.notes);
  return operations.length || noted.length ? { [sections.notes]: [...operations, ...new Set(noted.map((note) => worded(run, note)))] } : {};
}

export function runView(run: RunView, read?: unknown): JsonObject {
  if (read !== undefined) return readView(run, read);
  if (run.discarded !== undefined) return { [runRequestMembers.run_id]: run.id, [sections.status]: run.status, ...onceView(run) };
  const targets = setTargets(run);
  const confirmation = confirmationView(run, targets);
  const digest = confirmation?.[sections.digest];
  const { repeated, result } = runProjection(run);
  const file = run.fileRun;
  return {
    [runRequestMembers.run_id]: run.id, [sections.status]: run.status,
    ...errorView(run),
    ...questionsView(run, new ReplyForms()),
    ...(file === undefined ? {} : { [sections.file_set]: { [sections.phase]: file.phase, [sections.files_found]: file.inventory?.found.size ?? (run.items ?? []).length, ...(file.inventory === undefined ? { [sections.bytes]: file.totalBytes, [sections.files_in_phase]: file.cursor } : {}), ...(file.phase === phases.review ? { [sections.requests_reviewed]: file.reviewed.length } : {}), ...(file.phase === phases.send ? { [sections.approved_requests_remaining]: file.approved.size } : {}) } }),
    ...onceView(run),
    ...(run.recordRun === undefined ? {} : { [sections.record_set]: { [sections.phase]: run.recordRun.phase, [sections.items_in_phase]: run.recordRun.cursor, ...(run.recordRun.phase === phases.review ? { [sections.requests_reviewed]: run.recordRun.reviewed.length } : { [sections.approved_requests_remaining]: run.recordRun.approved.size }) } }),
    ...itemsView(run, targets, repeated),
    ...stepsView(run),
    ...stepResults(run),
    ...readTargets(run),
    ...(confirmation === undefined ? {} : { confirmation }),
    ...(run.status !== statuses.needs_confirmation || typeof digest !== "string" ? {} : { [sections.next]: { [sections.if_the_person_approves]: { [runRequestMembers.run_id]: run.id, [runRequestMembers.modes.confirm]: digest }, [sections.if_not]: { [runRequestMembers.run_id]: run.id, [runRequestMembers.modes.discard]: true } } }),
    ...readAs(run),
    ...withheldView(run),
    ...(result === undefined ? {} : { [sections.run_result]: result }),
    ...notesView(run),
    ...followUps(run),
  };
}
