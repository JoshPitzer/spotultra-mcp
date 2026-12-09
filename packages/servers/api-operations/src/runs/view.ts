import { readView } from "./read.js";
import { bytePage, capped, itemView, json, origin, pageBytes, pendingItem, readOnly, repeatedSteps, reviewedRecordRequest, reviewedRequest, setTargets, unfinished, worded, writeRequest, type Targets } from "./view-common.js";
import { targetsOf, usedMembers } from "./target-evidence.js";
import { itemOutcomes, outcomeOf, recordState, settled } from "./progress.js";
import { evidenceMembers, fallbackEvidence } from "./condition-evidence.js";
import { filesIn } from "./file-evidence.js";
import { inputOf, linkedOrigin, planStep, runsOnce } from "./run-facts.js";
import { KEYS, catalogConfig, compareModes, executionConfig, interleave, isObject, shortMember, type JsonObject, type JsonValue } from "@spotultra/server-core";
import { bindings, conditionForms, excludesValues, isChildRow, ownListRef, requestAnswers, roles, testReadings, type PlanStep, type SetCondition } from "../planning/index.js";
import { planningConfig } from "../planning/config.js";
import { listScopes } from "./codes.js";
import { runsConfig } from "./config.js";
import { conditionSays, type SentenceContext } from "./condition-sentences.js";
import { convertedSays, excludedSays, goneSays, kinComplete, memberValues, recordIdentity, recordNaming, unreadableSays } from "./match.js";
import type { ListRead, PendingWrite, RecordRun, ReviewedWrite, RunItem, RunState, Selection } from "./types.js";

const { codes, limits, members, texts } = runsConfig;
const requestNames = planningConfig.answers.request;
const statuses = codes.statuses;
const phases = codes.phases;
const effects = catalogConfig.effects;
const argumentNames = executionConfig.arguments;
const sections = members.sections;
const readNames = planningConfig.arguments.read;

const unnamedSummaries = new WeakMap<Selection, JsonObject>();

interface WriteGroup {
  count: number;
  sample: (PendingWrite | ReviewedWrite)[];
  after?: readonly string[];
  startsWork: boolean;
}

function cutTargets(total: number): JsonObject {
  return total > limits.max_names ? { targets_listed: limits.max_names } : {};
}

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

interface RepeatedReads {
  readonly per: ReadonlyMap<RunItem, JsonObject[]>;
  readonly result?: JsonObject;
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

function tally(counts: Record<string, number>, outcome: string): void {
  counts[outcome] = (counts[outcome] ?? 0) + 1;
}

function recordProgressView(run: RunState, items: readonly RunItem[], targets: Targets, stage: RecordRun): JsonObject {
  const current = stage.progress.snapshot(limits.max_names);
  const open = current.unfinished.map((item) => unfinished(run, item, targets)!);
  return {
    counts: {
      records: current.counts.records,
      steps: current.counts.steps,
      ...(items[0]?.batch === undefined ? {} : { targets: current.counts.targets }),
    },
    ...(current.unfinishedCount ? { not_completed_count: current.unfinishedCount, [sections.not_completed]: bytePage(open, pageBytes(run)) } : {}),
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

function sentenceContext(run: RunState): SentenceContext {
  return { steps: run.plan.steps, selections: run.selections };
}

function absentSelected(selection: Selection, records: string, condition: SetCondition): string {
  const adds = excludesValues(condition.alternatives?.operator) || condition.or_absent === true || testReadings(condition).some((reading) => reading.kind === "absent");
  if (!adds || condition.compare === compareModes.child_list) return "";
  const without = selection.records.filter((record) => memberValues(record, records, condition.member).every((value) => value === undefined || value === null)).length;
  return interleave(texts.condition_says.absent_count, [String(without), String(selection.records.length)]);
}

function conditionsReadAs(run: RunState, set = run.plan.set): JsonObject {
  const binding = set === undefined ? undefined : inputOf(run, set.ref)?.binding;
  const records = set === undefined ? undefined : planStep(run, set.ref)?.source?.[KEYS.records];
  if (binding?.kind !== bindings.set || records === undefined) return {};
  const selection = run.selections.get(set!.ref);
  const sentences = binding.where.map((condition) => conditionSays(sentenceContext(run), records, condition) + (selection === undefined ? "" : absentSelected(selection, records, condition)));
  return sentences.length ? { conditions_read_as: sentences } : {};
}

function lookedUp(run: RunState, steps: ReadonlySet<string>): JsonObject {
  const refs = new Set(run.plan.inputs.filter((input) => steps.has(input.step)).map((input) => linkedOrigin(run, input.ref, [bindings.same_as, bindings.context])));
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
  const byStep = new Map<string, WriteGroup>();
  for (const write of entries) {
    const group: WriteGroup = byStep.get(write.step) ?? { count: 0, sample: [], startsWork: false };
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
      ...(group.after === undefined ? {} : { condition: interleave(group.after.length > 1 ? texts.conditional_several : texts.conditional, [group.after.join(texts.list_separator)]) }),
      shown,
      ...(Array.isArray(files.files) && files.files.length ? files : {}),
      ...(group.count > shown.length ? { shown_count: shown.length, rest: texts.writes_rest } : {}),
      ...(group.startsWork ? { starts_work: texts.starts_work } : {}),
    };
  });
  const set = run.plan.set;
  const selection = set === undefined ? undefined : run.selections.get(set.ref);
  const sizes = items.flatMap((item) => item.batch === undefined ? [] : [item.batch.records.length]);
  const batches = sizes.length;
  const lookups = [...run.selections.entries()].filter(([step, held]) => step !== set?.ref && held.read.in_kind !== undefined).map(([step, held]) => ({ step, ...kinView(run, held.read, held) }));
  const batchFacts = [String(batches), String(Math.max(0, ...sizes))];
  const withheldIds = new Set(run.withheld.map((entry) => entry.id));
  const passing = run.on_failure !== undefined;
  const startsWork = [...byStep.values()].some((entry) => entry.startsWork);
  return {
    digest: confirmation.digest,
    ...(passing || confirmation.skip_digest !== undefined ? { on_failure: passing ? skipSays(startsWork) : texts.on_failure_stop } : {}),
    ...(confirmation.skip_digest === undefined ? {} : { failure_question: texts.failure_question, skip_failures: { digest: confirmation.skip_digest, says: skipSays(startsWork) + texts.skip_failures_choice, ...(batches > 1 ? { separate_requests: interleave(texts.separate_requests_skip, batchFacts) } : {}) } }),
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
