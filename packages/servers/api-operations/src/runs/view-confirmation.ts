import { runReadMembers } from "../protocol/runs.js";
import { bindings, fileFills, readAsView, roles, tableOf, uncheckedView, type PlanInput, type PlanStep } from "../planning/execution-contract.js";
import type { RunView, RunItemView } from "./state.js";
import { KEYS, canonicalJson, catalogConfig, interleave, type JsonObject, type JsonValue } from "@spotultra/server-core";
import { bytePage, capped, conditionsReadAs, json, kinView, origin, outsideView, pageBytes, pendingItem, reviewedRecordRequest, reviewedRequest, shownHeaders, withheldView, writeRequest, type Targets } from "./view-common.js";
import { targetsOf } from "./target-evidence.js";
import { filesIn } from "./file-evidence.js";
import { linkedOrigin, listedIn, poolMembers, runItems, runsOnce } from "./run-facts.js";
import { listScopes } from "./codes.js";
import { runsConfig } from "./config.js";
import { pendingReference } from "./sealed-request.js";
import { excludedSays, goneSays, unreadableSays } from "./record-explanation.js";
import type { PendingWrite, ReviewedWrite, Selection } from "./types.js";

const { codes, limits, members, texts } = runsConfig;
const { outcomes } = codes;
const effects = catalogConfig.effects;
const sections = members.sections;
const columns = members.tables;
const keys = members.table_keys;
const readNames = runReadMembers;

interface WriteGroup {
  count: number;
  sample: (PendingWrite | ReviewedWrite)[];
  after?: readonly string[];
  startsWork: boolean;
}

function cutTargets(total: number): JsonObject {
  return total > limits.max_names ? { [sections.targets_listed]: limits.max_names } : {};
}

function acceptedOutside(run: RunView): JsonObject {
  const accepted = [...run.selections.entries()].flatMap(([step, selection]) => (selection.outside_list ?? []).map((entry) => ({ [keys.step]: step, ...entry })));
  if (run.recordRun === undefined) return accepted.length ? { [sections.accepted_outside_list]: json(accepted) } : {};
  const shown = bytePage(capped(accepted), pageBytes(run));
  return shown.length ? { [sections.accepted_outside_list]: json(shown), ...(shown.length < accepted.length ? { [sections.accepted_outside_list_count]: accepted.length } : {}) } : {};
}

function awaitedReads(run: RunView): string[] {
  const items = runItems(run);
  return run.plan.steps.filter((step) => step.role === roles.goal && step.effect === effects.read && items.some((item) => item.steps.get(step.key)?.outcome === outcomes.awaiting_confirmation)).map((step) => step.key);
}

function filledBy(run: RunView, writes: ReadonlySet<string>): JsonObject {
  const steps = new Set([...writes, ...awaitedReads(run)]);
  const filled = run.plan.inputs.flatMap((input) => {
    const binding = input.binding;
    if (!steps.has(input.step)) return [];
    return (binding?.kind === bindings.hand_over ? [binding] : fileFills(binding)).flatMap((handed) => filledRow(run, input, handed));
  });
  const producers = run.plan.steps.filter((step) => filled.some((row) => row[sections.returned_by] === step.key));
  return {
    ...tableOf(sections.filled_by_earlier_steps, filled, columns.filled, keys.ref, [keys.ref, sections.text]),
    ...tableOf(sections.earlier_steps, producers.map((step) => earlierStep(run, step)), columns.earlier_steps, keys.step),
  };
}

function earlierStep(run: RunView, step: PlanStep): JsonObject {
  const given = run.plan.inputs.flatMap((input) => {
    const value = input.step === step.key && input.binding?.kind === bindings.value ? input.binding.value : undefined;
    const scalar = typeof value === "string" || typeof value === "number" || typeof value === "boolean";
    return scalar && String(value).length <= limits.max_given_length ? [{ [keys.ref]: input.ref, [sections.value]: value }] : [];
  });
  return { [keys.step]: step.key, [sections.operation]: step.operation, [sections.name]: step.name, ...(given.length ? { [sections.given]: given } : {}) };
}

function filledRow(run: RunView, input: PlanInput, { step, returns, text }: { readonly step: string; readonly returns: string; readonly text?: string }): JsonObject[] {
  const items = run.items ?? [];
  const holder = runsOnce(run, step) ? run.once : items.length === 1 ? items[0] : undefined;
  const entry = holder?.steps.get(step)?.returned?.find((candidate) => candidate.ref === input.ref && candidate.text === text);
  const awaited = holder?.steps.get(step)?.outcome === outcomes.awaiting_confirmation;
  return entry === undefined && !awaited ? [] : [{ [keys.ref]: input.ref, ...(text === undefined ? {} : { [sections.text]: text }), [sections.value]: entry?.value ?? pendingReference({ member: input.member, step, returns }), [sections.returned_by]: step }];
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
      group.targets.push({ ...(targets.get(item.record) ?? { [sections.name]: selection.names[item.index] ?? "", [keys.id]: json(item.identity ?? null) }), ...(item.withheld === undefined ? {} : { [sections.withheld]: true }) });
    }
  }
  const seen = capped([...groups.values()]).map((group) => ({ [sections.name]: group.name, [keys.id]: group.id, [sections.count]: group.count, [sections.targets]: group.targets }));
  return { [sections.group_count]: groups.size, [sections.groups]: bytePage(seen, pageBytes(run)) };
}

function callerScope(run: RunView, set = run.plan.set): JsonObject {
  const scoped = run.plan.steps.filter((step) => (step.key === set?.ref || step.key === set?.outer || set?.ancestors?.includes(step.key)) && step.source?.[KEYS.scope] === listScopes.caller).map((step) => step.source![KEYS.collection]);
  return scoped.length ? { [sections.scope]: interleave(texts.caller_scope_of, [[...new Set(scoped)].join(texts.list_separator)]) } : {};
}

function defaultedInputs(run: RunView, steps: ReadonlySet<string>): JsonObject {
  const filled = run.plan.inputs.flatMap((input) => {
    const binding = input.binding;
    if (binding?.kind !== bindings.defaulted || !steps.has(input.step)) return [];
    return [...new Set(binding.lookups.map((lookup) => lookup.step))].flatMap((key) => {
      const step = run.plan.steps.find((candidate) => candidate.key === key);
      const elements = binding.lookups.filter((lookup) => lookup.step === key && lookup.at.length > 0).map((lookup) => [...lookup.at]);
      const held = step?.repeat === undefined ? [{ selection: run.selections.get(key) }] : (run.items ?? []).map((item) => ({ [keys.item]: item.name, selection: item.selections?.get(key) }));
      return step?.source === undefined ? [] : held.flatMap(({ selection, ...item }) => selection === undefined ? [] : [{ [keys.ref]: input.ref, ...(elements.length ? { [keys.elements]: elements } : {}), ...item, [keys.value]: selection.identities[0] ?? null, [sections.from]: selection.names[0] ?? "" }]);
    });
  });
  return tableOf(sections.defaulted, capped(filled), columns.defaulted, keys.ref);
}

export function lookedUp(run: RunView, steps: ReadonlySet<string>): JsonObject {
  const found = lookedUpRows(run, steps);
  return { ...tableOf(sections.targets, capped(found), columns.targets, keys.ref), ...cutTargets(found.length) };
}

export function stepTarget(run: RunView, step: string): JsonObject {
  const byRef = new Map<JsonValue | undefined, JsonObject[]>();
  for (const row of lookedUpRows(run, new Set([step]))) byRef.set(row[keys.ref], [...byRef.get(row[keys.ref]) ?? [], row]);
  const found = [...byRef.values()].reverse().find((rows) => rows.length === 1)?.[0];
  if (found === undefined) return {};
  const { [sections.name]: name, [keys.id]: id } = found;
  return { ...(name === undefined ? {} : { [sections.target_name]: name }), ...(id === undefined ? {} : { [sections.target_id]: id }) };
}

function lookedUpRows(run: RunView, steps: ReadonlySet<string>): JsonObject[] {
  const refs = new Set(run.plan.inputs.filter((input) => steps.has(input.step) && input.binding?.kind !== bindings.defaulted).map((input) => linkedOrigin(run, input.ref, [bindings.same_as, bindings.context])));
  const found: JsonObject[] = run.plan.steps.flatMap((step) => {
    if (step.role !== roles.lookup || step.serves === undefined || !refs.has(step.serves) || step.source === undefined) return [];
    const selection = run.selections.get(step.key);
    const listed = selection?.list === undefined ? step : listedIn(poolMembers(run, step), selection) ?? step;
    return selection === undefined ? [] : selection.records.map((record) => ({ [keys.ref]: step.serves!, ...(step.at === undefined ? {} : { [keys.element]: [...step.at] }), ...targetsOf(run, listed, selection).get(record), [sections.records_read]: selection.read.records.length }));
  });
  const shown = new Set(found.map((entry) => entry[keys.ref]));
  for (const ref of refs) {
    const picked = run.picked.get(ref);
    if (picked === undefined || shown.has(ref)) continue;
    const step = { key: ref, source: picked.source, ...(picked.list === undefined ? {} : { list: picked.list }) } as PlanStep;
    const read = picked.selection.read.records.length;
    found.push(...picked.selection.records.map((record) => ({ [keys.ref]: ref, ...targetsOf(run, step, picked.selection).get(record), ...(read > 0 ? { [sections.records_read]: read } : {}) })));
  }
  return found;
}

function unnamedView(targets: Targets): JsonObject {
  const unnamed = [...targets.values()].filter((target) => target[sections.no_name] === true).length;
  return unnamed ? { [sections.unnamed]: interleave(texts.unnamed_targets, [String(unnamed), String(targets.size)]) } : {};
}

function confirmedLater(run: RunView, writes: readonly (PendingWrite | ReviewedWrite)[], count: number): JsonObject {
  return writes.every((write) => runsOnce(run, write.step)) ? { [sections.confirmed_later]: interleave(count === limits.singular ? texts.set_confirmed_later_one : texts.set_confirmed_later, [String(count)]) } : {};
}

function laterView(run: RunView, writes: readonly (PendingWrite | ReviewedWrite)[], count: number): JsonObject {
  const follows = run.plan.steps.some((step) => step.role === roles.goal && step.effect === effects.write && !runsOnce(run, step.key));
  return follows ? confirmedLater(run, writes, count) : {};
}

function writesTable(run: RunView, rows: readonly JsonObject[], total: number): JsonObject {
  const varying: readonly string[] = members.varying;
  const kept = varying.filter((field) => new Set(rows.map((row) => JSON.stringify(row[field] ?? null))).size > 1);
  const shown = rows.map((row) => {
    const step = run.plan.steps.find((candidate) => candidate.key === row[keys.step]);
    return { ...Object.fromEntries(Object.entries(row).filter(([field]) => !varying.includes(field) || kept.includes(field))), [sections.operation]: step?.operation ?? "" };
  });
  return {
    ...tableOf(sections.writes, shown, columns.writes, keys.step, columns.writes),
    ...(total > rows.length ? { [sections.requests]: total } : {}),
  };
}

function writeOrder(rows: readonly JsonObject[]): JsonObject[] {
  const order: readonly string[] = members.tables.writes;
  return rows.map((row) => {
    const { [sections.headers]: headers, ...rest } = Object.fromEntries(Object.entries(row).filter(([field]) => order.includes(field)));
    return { ...rest, ...shownHeaders(headers) };
  });
}

function afterView(groups: readonly (readonly [string, readonly string[] | undefined])[]): JsonObject {
  const after = groups.filter(([, steps]) => steps !== undefined && steps.length > 0);
  return after.length ? { [sections.after]: Object.fromEntries(after.map(([step, steps]) => [step, [...steps!]])) } : {};
}

function startsWorkView(steps: readonly string[]): JsonObject {
  return steps.length ? { [sections.starts_work]: [...new Set(steps)] } : {};
}

function skipView(skip: string | undefined): JsonObject {
  return skip === undefined ? {} : { [sections.skip_failures]: skip };
}

function reviewedConfirmation(run: RunView, reviewed: readonly ReviewedWrite[]): JsonObject {
  const confirmation = run.confirmation!;
  const first = reviewed.slice(0, limits.max_shown_writes).map((write) => reviewedRequest(run, write));
  const shown = bytePage(first, limits.file_batch.manifest_page_bytes);
  const files = run.fileRun!.fileSample.map((entry) => entry.file);
  const count = run.items?.length ?? 0;
  const steps = new Set(shown.map((write) => String(write[keys.step])));
  return {
    [sections.digest]: confirmation.digest,
    ...writesTable(run, writeOrder(shown), reviewed.length),
    ...afterView(reviewed.map((write) => [write.step, write.after] as const)),
    ...startsWorkView(reviewed.filter((write) => write.accepted_only === true).map((write) => write.step)),
    ...(files.length ? { [sections.files]: files } : {}),
    [sections.set]: { [sections.count]: count, [sections.records_read]: count, [sections.bytes]: run.fileRun!.totalBytes,
      ...confirmedLater(run, reviewed, count),
    },
    ...filledBy(run, steps),
    ...readAsView(run.plan.inputs),
    ...uncheckedView(run.plan.inputs),
    ...defaultedInputs(run, steps),
    ...skipView(confirmation.skip_digest),
  };
}

function filesOf(writes: readonly PendingWrite[]): JsonObject {
  const files = writes.flatMap((write) => filesIn(write.composed.display.body));
  return files.length ? { [sections.files]: files } : {};
}

function unshownFiles(files: JsonObject, rows: readonly JsonObject[]): JsonObject {
  const listed = files[sections.files];
  const shown = new Set(filesIn(rows).map(canonicalJson));
  const left = Array.isArray(listed) ? listed.filter((file) => !shown.has(canonicalJson(file))) : [];
  return left.length ? { [sections.files]: left } : {};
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
  const rows = [...byStep.entries()].flatMap(([key, group]) => {
    const previews = group.sample.map((write) => ({ [keys.step]: key, ...("composed" in write ? writeRequest(write, pendingItem(run, write)) : reviewedRecordRequest(run, write, false)) }));
    return run.recordRun === undefined ? previews : bytePage(previews, pageBytes(run));
  });
  const files = confirmation.reviewed === undefined ? filesOf(confirmation.writes) : { [sections.files]: entries.flatMap((write) => "files" in write ? [...write.files] : []) };
  const set = run.plan.set;
  const selection = set === undefined ? undefined : run.selections.get(set.ref);
  const sizes = items.flatMap((item) => item.batch === undefined ? [] : [item.batch.records.length]);
  const batches = sizes.length;
  const lookups = [...run.selections.entries()].filter(([step, held]) => step !== set?.ref && held.read.in_kind !== undefined).map(([step, held]) => ({ [keys.step]: step, ...kinView(run, held.read, held) }));
  const withheldIds = new Set(run.withheld.map((entry) => entry.id));
  return {
    [sections.digest]: confirmation.digest,
    ...skipView(confirmation.skip_digest),
    ...filledBy(run, new Set(byStep.keys())),
    ...tableOf(sections.converted, capped(run.conversions).map((entry) => ({ [keys.ref]: entry.ref, [keys.read]: entry.read, [keys.sent]: entry.sent })), columns.converted, keys.ref),
    ...lookedUp(run, new Set(byStep.keys())),
    ...readAsView(run.plan.inputs),
    ...uncheckedView(run.plan.inputs),
    ...defaultedInputs(run, new Set(byStep.keys())),
    ...(run.plan.sets ? { [sections.sets]: run.plan.sets.map((group) => {
      const selected = run.selections.get(group.ref);
      return { [keys.ref]: group.ref, [keys.step]: group.step, [sections.count]: selected?.records.length ?? 0, [sections.records_read]: selected?.read.records.length ?? 0,
        ...(selected ? { [sections.list_complete]: selected.read.complete, ...conditionsReadAs(run, group), ...callerScope(run, group), ...kinView(run, selected.read, selected), ...outsideView(selected), ...(selected.excluded?.length ? { [sections.excluded]: json(selected.excluded) } : {}) } : {}) };
    }) } : selection === undefined ? {} : {
      [sections.set]: {
        [sections.count]: selection.records.length, [sections.sent_to]: selection.records.length - run.withheld.length, [sections.records_read]: selection.read.records.length,
        ...laterView(run, entries, selection.records.length - run.withheld.length),
        ...conditionsReadAs(run),
        ...unnamedView(targets),
        ...(set?.outer === undefined
          ? { [sections.targets]: capped(selection.records).map((record, index) => ({ ...(targets.get(record) ?? { [sections.name]: selection.names[index] ?? "", [keys.id]: json(selection.identities[index] ?? null) }), ...(origin(run, record) === undefined ? {} : { [sections.found_through]: origin(run, record)! }), ...(withheldIds.has(selection.identities[index] ?? null) ? { [sections.withheld]: true } : {}) })), ...cutTargets(selection.records.length) }
          : setGroups(run, selection, items, targets)),
        ...callerScope(run),
        ...kinView(run, selection.read, selection),
        ...(selection.unreadable === undefined ? {} : { [sections.unreadable]: selection.unreadable.map((entry) => ({ [sections.says]: unreadableSays(entry), [sections.member]: entry.member, [sections.count]: entry.count, [sections.example]: entry.example })) }),
        ...(selection.gone === undefined ? {} : { [sections.gone]: { [sections.says]: goneSays(selection.gone), [sections.count]: selection.gone.length, [sections.records]: capped(selection.gone).map((entry) => ({ [sections.name]: entry.name, [keys.id]: entry.id, [sections.list]: entry.list, ...(entry.http_status === undefined ? {} : { [members.error.http_status]: entry.http_status }), ...(entry.error_code === undefined ? {} : { [members.error.error_code]: entry.error_code }) })) } }),
        ...(selection.excluded === undefined ? {} : { [sections.excluded]: selection.excluded.map((entry) => ({ [sections.says]: excludedSays(entry), [sections.count]: entry.names.length, [sections.names]: capped(entry.names) })) }),
      },
    }),
    ...withheldView(run),
    ...acceptedOutside(run),
    ...(run.recordRun === undefined ? {} : { [sections.targets_read]: { [readNames.targets]: true }, [sections.evidence_read]: { [readNames.evidence]: true } }),
    ...(lookups.length ? { [sections.in_kind_lookups]: lookups } : {}),
    ...(batches > 1 ? { [sections.batches]: [batches, Math.max(0, ...sizes)] } : {}),
    ...writesTable(run, writeOrder(rows), entries.length),
    ...afterView([...byStep.entries()].map(([key, group]) => [key, group.after] as const)),
    ...startsWorkView([...byStep.entries()].filter(([, group]) => group.startsWork).map(([key]) => key)),
    ...unshownFiles(files, rows),
  };
}
