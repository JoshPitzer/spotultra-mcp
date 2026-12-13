import { runReadMembers } from "../protocol/runs.js";
import { bindings, listLabel, roles, uncheckedView, type PlanStep } from "../planning/execution-contract.js";
import type { RunView, RunItemView } from "./state.js";
import { KEYS, catalogConfig, interleave, type JsonObject, type JsonValue } from "@spotultra/server-core";
import { bytePage, capped, conditionsReadAs, json, kinView, origin, outsideView, pageBytes, pendingItem, reviewedRecordRequest, reviewedRequest, skipSays, withheldView, writeRequest, type Targets } from "./view-common.js";
import { targetsOf } from "./target-evidence.js";
import { filesIn } from "./file-evidence.js";
import { linkedOrigin, listedIn, poolMembers, runsOnce } from "./run-facts.js";
import { listScopes } from "./codes.js";
import { runsConfig } from "./config.js";
import { convertedSays, excludedSays, goneSays, unreadableSays } from "./record-explanation.js";
import type { PendingWrite, ReviewedWrite, Selection } from "./types.js";

const { limits, members, texts } = runsConfig;
const effects = catalogConfig.effects;
const sections = members.sections;
const readNames = runReadMembers;

interface WriteGroup {
  count: number;
  sample: (PendingWrite | ReviewedWrite)[];
  after?: readonly string[];
  startsWork: boolean;
}

function cutTargets(total: number): JsonObject {
  return total > limits.max_names ? { targets_listed: limits.max_names } : {};
}

function acceptedOutside(run: RunView): JsonObject {
  const accepted = [...run.selections.entries()].flatMap(([step, selection]) => (selection.outside_list ?? []).map((entry) => ({ step, ...entry })));
  if (run.recordRun === undefined) return accepted.length ? { accepted_outside_list: json(accepted) } : {};
  const shown = bytePage(capped(accepted), pageBytes(run));
  return shown.length ? { accepted_outside_list: json(shown), ...(shown.length < accepted.length ? { accepted_outside_list_count: accepted.length } : {}) } : {};
}

function filledBy(run: RunView, steps: ReadonlySet<string>): JsonObject {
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

function setGroups(run: RunView, selection: Selection, items: readonly RunItemView[], targets: Targets): JsonObject {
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

function callerScope(run: RunView, set = run.plan.set): JsonObject {
  const scoped = run.plan.steps.filter((step) => (step.key === set?.ref || step.key === set?.outer || set?.ancestors?.includes(step.key)) && step.source?.[KEYS.scope] === listScopes.caller).map((step) => step.source![KEYS.collection]);
  return scoped.length ? { scope: interleave(texts.caller_scope_of, [[...new Set(scoped)].join(texts.list_separator)]) } : {};
}

function defaultedInputs(run: RunView, steps: ReadonlySet<string>): JsonObject {
  const filled = run.plan.inputs.flatMap((input) => {
    const binding = input.binding;
    if (binding?.kind !== bindings.defaulted || !steps.has(input.step)) return [];
    return [...new Set(binding.lookups.map((lookup) => lookup.step))].flatMap((key) => {
      const step = run.plan.steps.find((candidate) => candidate.key === key);
      const source = step?.source;
      const elements = binding.lookups.filter((lookup) => lookup.step === key && lookup.at.length > 0).map((lookup) => [...lookup.at]);
      const held = step?.repeat === undefined ? [{ selection: run.selections.get(key) }] : (run.items ?? []).map((item) => ({ item: item.name, selection: item.selections?.get(key) }));
      return source === undefined ? [] : held.flatMap(({ selection, ...item }) => selection === undefined ? [] : [{ ref: input.ref, ...(elements.length ? { elements } : {}), ...item, value: selection.identities[0] ?? null, list: listLabel(source), record: selection.names[0] ?? "" }]);
    });
  });
  return filled.length ? { [sections.defaulted]: { says: texts.defaulted_says, inputs: capped(filled) } } : {};
}

function chosenMark(run: RunView, ref: string): JsonObject {
  return run.picked.has(ref) ? { chosen: true } : {};
}

function lookedUp(run: RunView, steps: ReadonlySet<string>): JsonObject {
  const refs = new Set(run.plan.inputs.filter((input) => steps.has(input.step) && input.binding?.kind !== bindings.defaulted).map((input) => linkedOrigin(run, input.ref, [bindings.same_as, bindings.context])));
  const found = run.plan.steps.flatMap((step) => {
    if (step.role !== roles.lookup || step.serves === undefined || !refs.has(step.serves) || step.source === undefined) return [];
    const selection = run.selections.get(step.key);
    const listed = selection?.list === undefined ? step : listedIn(poolMembers(run, step), selection) ?? step;
    return selection === undefined ? [] : selection.records.map((record) => ({ for: step.serves!, ...(step.at === undefined ? {} : { element: [...step.at] }), list: listed.source![KEYS.collection], ...targetsOf(run, listed, selection).get(record), ...chosenMark(run, step.serves!) }));
  });
  const shown = new Set(found.map((entry) => entry.for));
  for (const ref of refs) {
    const picked = run.picked.get(ref);
    if (picked === undefined || shown.has(ref)) continue;
    const step = { key: ref, source: picked.source, ...(picked.list === undefined ? {} : { list: picked.list }) } as PlanStep;
    found.push(...picked.selection.records.map((record) => ({ for: ref, list: picked.source[KEYS.collection], ...targetsOf(run, step, picked.selection).get(record), ...chosenMark(run, ref) })));
  }
  return found.length ? { [sections.targets]: capped(found), ...cutTargets(found.length) } : {};
}

function unnamedView(targets: Targets): JsonObject {
  const unnamed = [...targets.values()].filter((target) => target.no_name === true).length;
  return unnamed ? { unnamed: interleave(texts.unnamed_targets, [String(unnamed), String(targets.size)]) } : {};
}

function laterView(run: RunView, writes: readonly (PendingWrite | ReviewedWrite)[], count: number): JsonObject {
  const follows = run.plan.steps.some((step) => step.role === roles.goal && step.effect === effects.write && !runsOnce(run, step.key));
  return follows && writes.every((write) => runsOnce(run, write.step)) ? { confirmed_later: interleave(count === limits.singular ? texts.set_confirmed_later_one : texts.set_confirmed_later, [String(count)]) } : {};
}

function reviewedConfirmation(run: RunView, reviewed: readonly ReviewedWrite[]): JsonObject {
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
    ...uncheckedView(run.plan.inputs),
    ...defaultedInputs(run, new Set(shown.map((write) => String(write.step)))),
    ...(run.on_failure === undefined ? {} : { on_failure: skipSays(startsWork) }),
    ...(confirmation.skip_digest === undefined ? {} : { on_failure: texts.on_failure_stop, failure_question: texts.failure_question, skip_failures: { digest: confirmation.skip_digest, says: skipSays(startsWork) + texts.skip_failures_choice } }),
  };
}

function filesOf(writes: readonly PendingWrite[]): JsonObject {
  const files = writes.flatMap((write) => filesIn(write.composed.display.body));
  return files.length ? { files } : {};
}

export function confirmationView(run: RunView, targets: Targets): JsonObject | undefined {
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
    ...uncheckedView(run.plan.inputs),
    ...defaultedInputs(run, new Set(byStep.keys())),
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
