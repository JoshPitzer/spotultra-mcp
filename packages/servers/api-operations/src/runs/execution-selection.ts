import { evidenceMembers, fallbackEvidence } from "./condition-evidence.js";
import { evaluateChildren } from "./child-selection.js";
import { conditionLeaves, conditionMembers } from "../planning/where.js";
import { kinSummary, matchQuestion, probeText, statusText } from "./match-question.js";
import { canonicalJson, KEYS, catalogConfig, compareModes, executionConfig, interleave, isObject, readPath, recordMemberPath, requestAddress, shortMember, type IdentitySource, type InvocationOutcome, type JsonObject, type JsonValue } from "@spotultra/server-core";
import { appliesToItem, choiceItem, choiceScope, copiedMembers, goneBefore, markGone, resultItem, sourceRef, recordOrigin, runsOnce, planStep } from "./run-facts.js";
import { likelyValues } from "../planning/words.js";
import { RunStop } from "./run-errors.js";
import { listLabel, absentOnly, bindings, readerKinds, roles, excludesValues, fragmentSays, goalsBefore, normalized, readable, typedMatch, type Question, type SelectSpec, type Plan, type PlanStep, type SetCondition, type UnlistedProbe } from "../planning/index.js";
import { listScopes, pagingModes } from "./codes.js";
import { runsConfig } from "./config.js";
import { type Narrowing, recordShow, suppliedMember, selectionTruth, carried, equalValue, excludedSays, goneSays, kinComplete, unreadableSays, lookupCandidates, memberValue, memberValues, recordIdentity, recordName, sameRecordKey, satisfies, sentIdentity } from "./match.js";
import type { GoneParent, UnverifiedLookup, ChildMatchProgress, Excluded, ListRead, NestedSelectionProgress, OuterRecord, OutsideList, ProbeRead, RecordConditionProgress, RunItem, RunState, Selection } from "./types.js";
import { assemble, type MemberValue } from "./values.js";
import { planningConfig } from "../planning/config.js";
import type { RunnerDependencies } from "./runner-types.js";
import { chosen, RunTokens } from "./tokens.js";
import type { RunCatalog } from "./execution-catalog.js";
import { type RunInputs, Waiting } from "./execution-inputs.js";
import type { RunLists } from "./execution-lists.js";
import type { RunTransport } from "./execution-transport.js";
import { executionInput, executionHeld, executionGoals, executionFailedRecord, executionTracksRecordSelection, executionSelections, executionWorkBudget, executionFailure, executionAccepted } from "./execution-facts.js";

const { codes, limits, members, texts } = runsConfig;

const stops = codes.stop_reasons;
const tokenKinds = codes.token_kinds;
const errorMembers = members.error;
const invoked = executionConfig.invoke.statuses;
const effects = catalogConfig.effects;
const signInCodes: readonly string[] = [executionConfig.codes.delegated_identity_unavailable];
const pausing: readonly string[] = [limits.paused_reason, ...signInCodes];
const refSeparator = planningConfig.refs.separator;

interface NestedContext extends RunItem {
  readonly outer: OuterRecord;
  readonly conditionValues: Map<string, JsonValue | undefined>;
  readonly unverified: UnverifiedLookup[];
}

export interface Matching {
  readonly unverified?: readonly UnverifiedLookup[];
  readonly records: readonly unknown[];
  readonly where: readonly SetCondition[];
  readonly undecided: readonly string[];
  readonly excluded?: Selection["excluded"];
}

export class RunSelection {
  private readonly waits = new Map<string, readonly string[]>();
  private readonly relatedEdges = new Set<string>();

  constructor(private readonly deps: Pick<RunnerDependencies, "corpus">, private readonly run: RunState, private readonly signal: AbortSignal, private readonly catalog: RunCatalog, private readonly inputs: RunInputs, private readonly lists: RunLists, private readonly transport: RunTransport, private readonly tokens: RunTokens) {}

  private waited(step: PlanStep): readonly string[] {
    const known = this.waits.get(step.key);
    if (known !== undefined) return known;
    const found = step.role === roles.goal ? [] : goalsBefore(this.run.plan.steps, step.key);
    this.waits.set(step.key, found);
    return found;
  }

  async lookedUp(goal: PlanStep, item: RunItem): Promise<boolean> {
    for (const step of this.run.plan.steps) {
      const waited = this.waited(step);
      if ((!waited.length && step.repeat === undefined) || executionSelections(this.run, step, item).has(step.key) || !this.serves(step, goal)) continue;
      if (waited.some((key) => executionHeld(this.run, item, key)?.outcome !== invoked.completed)) return false;
      try { await this.resolveStep(step, item); }
      catch (error) {
        if (error instanceof Waiting) return false;
        throw error;
      }
    }
    return true;
  }

  private serves(step: PlanStep, goal: PlanStep): boolean {
    const owner = executionInput(this.run, step.serves ?? "")?.step;
    const via = owner === undefined || owner === goal.key ? undefined : planStep(this.run, owner);
    return owner === goal.key || via?.role === roles.lookup && this.serves(via, goal);
  }

  async resolve(required?: ReadonlySet<string>): Promise<void> {
    const nested = new Set<string>();
    for (const set of this.run.plan.sets ?? (this.run.plan.set ? [this.run.plan.set] : [])) {
      if (set.outer) for (const ref of [...(set.ancestors ?? [set.outer]).slice(1), ...(set.collections ?? [set.ref])]) nested.add(ref);
    }
    for (const ref of [...nested]) {
      const binding = executionInput(this.run, ref)?.binding;
      if (binding?.kind !== bindings.set) continue;
      for (const condition of conditionLeaves(binding.where).flatMap((entry) => [entry, ...entry.alternatives?.of ?? []])) {
        if (condition.resource_step !== undefined) nested.add(condition.resource_step);
      }
    }
    for (const step of this.run.plan.steps) {
      if (step.role === roles.goal || step.repeat !== undefined || nested.has(step.key) || this.run.selections.has(step.key) || (required ? !required.has(step.key) : this.waited(step).length > 0)) continue;
      try { await this.resolveStep(step); }
      catch (error) {
        if (!(error instanceof Waiting)) throw error;
      }
    }
  }

  async lookup(step: PlanStep, source: IdentitySource, item?: RunItem): Promise<ListRead> {
    let entries: MemberValue[];
    try { entries = this.inputs.memberValues(step.key, item); }
    catch (error) {
      if (error instanceof Waiting) throw new RunStop(stops.lookup_after_write, step.key);
      throw error;
    }
    const values = assemble(entries, await this.catalog.slots(step.operation));
    return this.unique(await this.lists.readList(step.operation, source[KEYS.records], source[KEYS.paging], values, entries), source, step);
  }

  async resolveStep(step: PlanStep, item?: RunItem, correction?: SelectSpec): Promise<void> {
    const source = step.source;
    if (source === undefined) return;
    const served = step.serves === undefined ? undefined : executionInput(this.run, step.serves);
    const binding = served?.binding;
    const picks = this.run.picks.filter((pick) => pick.ref === step.serves && (step.repeat === undefined ? pick.scope === undefined : item !== undefined && pick.scope === choiceScope(this.run, item, step)));
    const keptPick = binding?.kind === bindings.each ? undefined : picks.at(-1);
    const tokenKey = keptPick?.token ?? (binding?.kind === bindings.select ? binding.token : step.condition_match?.token);
    if (correction === undefined && tokenKey !== undefined && step.repeat === undefined && !this.run.recheckTargets) {
      executionSelections(this.run, step, item).set(step.key, chosen(this.tokens.token(tokenKey, step.key, step.operation)));
      return;
    }
    const perRecord = this.run.plan.inputs.some((input) => input.step === step.key && input.binding?.kind === bindings.record_member);
    if (step.role === roles.condition && perRecord) return;
    const read = correction === undefined ? await this.lookup(step, source, item) : (step.repeat !== undefined && item !== undefined ? item.lookups : this.run.lookups)?.get(step.key) ?? await this.lookup(step, source, item);
    (step.repeat !== undefined && item !== undefined ? item.lookups ??= new Map() : this.run.lookups).set(step.key, read);
    if (step.role === roles.selection) { executionSelections(this.run, step, item).set(step.key, await this.select(step, source, read)); return; }
    const specs: readonly { token?: string; id?: string; match?: Readonly<Record<string, JsonValue>> }[] = correction !== undefined ? [correction] : tokenKey !== undefined ? [{ token: tokenKey }] : binding?.kind === bindings.each ? binding.elements : step.role === roles.condition ? (step.condition_match === undefined ? [] : [step.condition_match]) : binding?.kind === bindings.select ? [binding] : [];
    const consumerMember = served === undefined ? undefined : this.catalog.memberDocument(served);
    const matching = await this.recordMatcher(step, source, item);
    const selected: unknown[] = [];
    const outside: OutsideList[] = [];
    for (const selection of specs) {
      const picked = binding?.kind === bindings.each ? picks.findLast((pick) => canonicalJson(pick.selection ?? null) === canonicalJson({ ...(selection.match === undefined ? {} : { match: selection.match }), ...(selection.id === undefined ? {} : { id: selection.id }) })) : undefined;
      const selectedToken = picked?.token ?? selection.token;
      const token = selectedToken === undefined ? undefined : this.tokens.token(selectedToken, step.key, step.operation, this.run.recheckTargets);
      if (token && step.repeat === undefined && !this.run.recheckTargets) { selected.push(token.record); continue; }
      const spec = token === undefined ? selection : { id: String(token.value) };
      const candidates = matching(read.records, spec);
      if (correction === undefined && candidates.length === 0 && spec.id !== undefined && (step.if_unlisted ?? []).length > 0) {
        const accepted = await this.outsideList(step, source, read, spec.id, item);
        selected.push(accepted.record);
        outside.push(accepted.report);
        continue;
      }
      if (candidates.length !== 1 || !read.complete) throw this.matchQuestion(step, source, read, candidates, spec, item);
      selected.push(candidates[0]);
    }
    const consumerMany = consumerMember?.[KEYS.many];
    if (binding?.kind === bindings.each && consumerMany !== undefined) this.inputs.checkElements(served!, consumerMany, selected, this.inputs.splittable(served!));
    const selection: Selection = {
      records: selected, identities: selected.map((record) => sentIdentity(source, (member) => this.inputs.bound(record, source[KEYS.records], member, step.key)) as JsonValue),
      names: selected.map((record) => this.selectedName(record, source)), read, ...(outside.length ? { outside_list: outside } : {}),
    };
    executionSelections(this.run, step, item).set(step.key, selection);
    if (keptPick && selection.names.length === 1) {
      this.run.chosen = this.run.chosen.map((choice) => choice.ref === keptPick.ref ? { ...choice, name: selection.names[0]! } : choice);
    }
  }

  async recordMatcher(step: PlanStep, source: IdentitySource, item?: RunItem) {
    const served = step.serves === undefined ? undefined : executionInput(this.run, step.serves);
    const narrow = await this.narrowing(source);
    const constraints = this.constraints(step, source, item);
    const meanings = served === undefined ? undefined : this.catalog.memberDocument(served)?.[KEYS.meanings];
    const fit = served === undefined ? undefined : this.catalog.preparedForm(planStep(this.run, served.step)?.operation ?? "")?.fit;
    return (records: readonly unknown[], spec: Pick<SelectSpec, "match" | "id">) => lookupCandidates(records, source, spec, narrow, constraints, meanings,
      fit === undefined || served === undefined ? undefined : (value) => typeof value === "string" ? fit(served.member, value).value : value);
  }

  async restoreChoices(question: Question): Promise<Question> {
    const previousRead = question.facts?.read;
    if (question.lookup !== undefined || !isObject(previousRead) || typeof previousRead.step !== "string" || question.facts?.list_complete !== true) return question;
    const step = planStep(this.run, previousRead.step);
    const binding = executionInput(this.run, question.ref)?.binding;
    if (step?.source === undefined || binding?.kind !== bindings.select && binding?.kind !== bindings.each) return question;
    const item = choiceItem(this.run, question);
    const read = await this.lookup(step, step.source, item);
    const matching = await this.recordMatcher(step, step.source, item);
    const stated = question.facts?.selection_spec;
    const selection = isObject(stated) ? { ...(isObject(stated.match) ? { match: stated.match } : {}), ...(typeof stated.id === "string" ? { id: stated.id } : {}) }
      : binding.kind === bindings.select ? binding : binding.elements[0] ?? {};
    const restored = this.matchQuestion(step, step.source, read, matching(read.records, selection), selection, item, undefined, question);
    await this.tokens.written();
    return restored.question ?? question;
  }

  private selectedName(record: unknown, source: IdentitySource): string {
    const report = record !== null && typeof record === "object" ? this.run.unlisted.get(record) : undefined;
    if (report === undefined || report.name !== undefined) return report?.name ?? recordName(record, source);
    return interleave(texts.unlisted_name, [String(report.id)]);
  }

  private probeFailure(probe: UnlistedProbe, error: unknown): ProbeRead {
    if (error instanceof RunStop && error.reason === stops.compose_refused && !this.signal.aborted) return { operation: probe.operation, kind: probe.kind, status: error.reason };
    const outcome = error instanceof RunStop ? error.outcome : undefined;
    if (outcome === undefined || this.signal.aborted || outcome.status !== invoked.failed && outcome.status !== invoked.refused) throw error;
    return { operation: probe.operation, kind: probe.kind, status: outcome.status, ...(outcome.http_status === undefined ? {} : { http_status: outcome.http_status }) };
  }

  private async probe(probe: UnlistedProbe, source: IdentitySource, values: Record<string, unknown>, id: string): Promise<{ readonly read: ProbeRead; readonly record?: unknown }> {
    if (probe.kind === readerKinds.list) {
      try {
        const read = await this.lists.readBase(probe.operation, probe.records ?? "", probe.paging ?? { [KEYS.by]: pagingModes.none }, values);
        return { read: { operation: probe.operation, kind: probe.kind, status: invoked.completed, ...(read.http_status === undefined ? {} : { http_status: read.http_status }) }, record: {} };
      } catch (error) { return { read: this.probeFailure(probe, error) }; }
    }
    let outcome: InvocationOutcome;
    try { outcome = await this.transport.read(probe.operation, values, false); }
    catch (error) { return { read: this.probeFailure(probe, error) }; }
    if (outcome.status !== invoked.completed) return { read: this.probeFailure(probe, executionFailure(probe.operation, outcome)) };
    const path = recordMemberPath(source[KEYS.records], source[KEYS.identity]);
    const same = path !== undefined && equalValue(readPath(outcome.body, path), id);
    const read: ProbeRead = { operation: probe.operation, kind: probe.kind, status: same ? invoked.completed : limits.different_id_status, ...(outcome.http_status === undefined ? {} : { http_status: outcome.http_status }) };
    return same && isObject(outcome.body) ? { read, record: outcome.body } : { read };
  }

  private async outsideList(step: PlanStep, source: IdentitySource, read: ListRead, id: string, item?: RunItem): Promise<{ readonly record: object; readonly report: OutsideList }> {
    const parents = this.inputs.memberValues(step.key, item).filter((entry) => requestAddress(entry.member)?.section === planningConfig.readers.path_section);
    const tried: ProbeRead[] = [];
    for (const probe of step.if_unlisted ?? []) {
      const entries = [...parents.filter((entry) => entry.member !== probe.input), { member: probe.input, value: id }];
      const attempt = await this.probe(probe, source, assemble(entries, await this.catalog.slots(probe.operation)), id);
      if (attempt.record === undefined) { tried.push(attempt.read); continue; }
      const path = recordMemberPath(source[KEYS.records], source[KEYS.identity]) ?? [];
      const record: object = probe.kind === readerKinds.record ? attempt.record as object : path.reduceRight<unknown>((inner, segment) => ({ [segment]: inner }), id) as object;
      const nameMember = source[KEYS.name];
      const named = probe.kind === readerKinds.record && nameMember !== null ? memberValue(record, source[KEYS.records], nameMember) : undefined;
      const report: OutsideList = {
        id, list: source[KEYS.operation], collection: source[KEYS.collection], list_complete: read.complete,
        ...(typeof named === "string" && named.length ? { name: named } : {}), proven_by: attempt.read, tried,
      };
      this.run.unlisted.set(record, report);
      this.run.notes.push(interleave(texts.outside_list_note, [id, source[KEYS.collection], source[KEYS.operation], probe.operation, statusText(attempt.read), tried.length ? interleave(texts.tried_first, [tried.map((entry) => probeText(entry)).join(texts.list_separator)]) : ""]));
      return { record, report };
    }
    throw this.matchQuestion(step, source, read, [], { id }, item, tried);
  }

  private async narrowing(source: IdentitySource): Promise<Map<string, Narrowing>> {
    const narrow = new Map<string, Narrowing>();
    const conditions = this.catalog.listEntry(source[KEYS.operation], source[KEYS.records])?.[KEYS.conditions] ?? [];
    for (const entry of source[KEYS.select_by] ?? []) {
      const meanings = conditions.find((condition) => condition[KEYS.member] === entry[KEYS.member])?.[KEYS.meanings];
      narrow.set(entry[KEYS.member], { values: await this.deps.corpus.enumValues(entry[KEYS.enum_ref]), ...(meanings === undefined ? {} : { meanings }) });
    }
    for (const entry of typedMatch(conditions, source[KEYS.records])) {
      if (narrow.has(entry.member)) continue;
      const condition = conditions.find((candidate) => candidate[KEYS.member] === entry.member)!;
      if (entry.compare !== compareModes.fixed_values) { narrow.set(entry.member, { compare: entry.compare, values: [] }); continue; }
      const enumRef = condition[KEYS.enum_ref];
      narrow.set(entry.member, { values: condition[KEYS.values] ?? (enumRef === undefined ? [] : await this.deps.corpus.enumValues(enumRef)), ...(condition[KEYS.meanings] === undefined ? {} : { meanings: condition[KEYS.meanings] }) });
    }
    return narrow;
  }

  private constraints(step: PlanStep, source: IdentitySource, item?: RunItem): { member: string; value: unknown }[] {
    const consumer = step.serves === undefined ? undefined : executionInput(this.run, step.serves)?.step;
    if (consumer === undefined) return [];
    return (source[KEYS.match] ?? []).map((entry) => {
      const target = executionInput(this.run, consumer + refSeparator + entry[KEYS.equals]);
      return { member: entry[KEYS.record_member], value: target === undefined ? undefined : this.inputs.resolveBinding(target, target.binding, item) };
    });
  }

  private incomplete(collection: string, read: ListRead): RunStop {
    const reasons: Readonly<Record<string, string>> = texts.stop_reasons;
    const stop = read.stop;
    const cause = stop?.reason ?? (read.first_page_only ? pagingModes["first-page-only"] : undefined);
    const reason = cause === undefined ? reasons.unknown! : reasons[cause] ?? cause;
    const error = stop?.page_error;
    const stated = error?.[errorMembers.http_status];
    const errorCode = error?.[errorMembers.error_code];
    const plainCode = error?.[errorMembers.code];
    const httpStatus = typeof stated === "number" ? String(stated) : undefined;
    const code = typeof errorCode === "string" || typeof errorCode === "number" ? String(errorCode) : typeof plainCode === "string" ? plainCode : texts.no_code;
    const answer = httpStatus === undefined ? "" : interleave(texts.page_answer, [httpStatus, code, stop?.retry_after_ms === undefined ? "" : interleave(texts.retry_after, [String(stop.retry_after_ms)])]);
    return new RunStop(stops.list_incomplete, interleave(texts.list_incomplete, [collection, reason, String(read.pages), String(read.records.length)]) + answer + texts.list_incomplete_remedy, undefined, undefined, {
      list: collection, stop_reason: cause ?? null, pages_read: read.pages, records_read: read.records.length,
      ...(httpStatus === undefined ? {} : { http_status: Number(httpStatus) }), ...(errorCode === undefined ? {} : { error_code: code }), ...(stop?.retry_after_ms === undefined ? {} : { retry_after_ms: stop.retry_after_ms }), resumable: false,
    });
  }

  private unique(read: ListRead, source: IdentitySource, step: PlanStep): ListRead {
    const stated = this.catalog.listEntry(source[KEYS.operation], source[KEYS.records])?.[KEYS.key];
    const unkeyed = stated === null;
    const copied = unkeyed ? copiedMembers(this.run, step) : [];
    const seen = new Set<string>();
    const kept: unknown[] = [];
    for (const record of read.records) {
      const key = sameRecordKey(record, source, stated, copied);
      if (key !== undefined && seen.has(key)) continue;
      if (key !== undefined) seen.add(key);
      kept.push(record);
    }
    const dropped = read.records.length - kept.length;
    if (dropped === 0) return read;
    this.run.notes.push(interleave(unkeyed ? texts.identical_dropped : texts.duplicates_dropped, [source[KEYS.collection], String(dropped)]));
    return { ...read, records: kept, duplicates: dropped };
  }

  matchQuestion(step: PlanStep, source: IdentitySource, read: ListRead, candidates: readonly unknown[], spec: { readonly match?: Readonly<Record<string, JsonValue>>; readonly id?: string }, item?: RunItem, unconfirmed?: readonly ProbeRead[], previousQuestion?: Question, full = false): RunStop {
    if (!read.complete && !read.first_page_only && unconfirmed === undefined) return this.incomplete(listLabel(source), read);
    const everything = candidates.length === 0 && read.complete;
    const eligible = everything ? lookupCandidates(read.records, source, {}, new Map(), this.constraints(step, source, item)) : candidates;
    const offered = eligible.filter((record) => {
      const id = memberValue(record, source[KEYS.records], source[KEYS.identity]);
      return id !== undefined && id !== null;
    });
    const nameMember = source[KEYS.name];
    const named = nameMember === null ? undefined : spec.match?.[nameMember];
    const names = everything && typeof named === "string" ? offered.map((record) => recordName(record, source)) : [];
    const likely = everything && typeof named === "string" ? likelyValues([named], names) : [];
    const suggestion = likely.length === 1 ? String(likely[0]) : undefined;
    if (suggestion !== undefined) {
      const index = names.indexOf(suggestion);
      offered.unshift(...offered.splice(index, 1));
    }
    const previous = new Map<JsonValue, string>();
    const preview = previousQuestion?.facts?.candidates;
    if (Array.isArray(preview)) {
      for (const choice of preview) if (isObject(choice) && typeof choice.token === "string" && choice.id != null) previous.set(choice.id, choice.token);
    }
    const visible = full ? offered : offered.slice(0, limits.candidate_preview_size);
    const shown = visible.map((record) => {
      const name = recordName(record, source);
      const id = sentIdentity(source, (member) => memberValue(record, source[KEYS.records], member)) as JsonValue;
      const token = previous.get(id) ?? this.tokens.register({ kind: tokenKinds.record, operation: step.operation, value: id, record, name });
      return { record, name, id, token };
    });
    if (shown.length) this.tokens.save();
    const used = Object.keys(spec.match ?? {});
    const unreturned = candidates.length === 0 ? this.unreturned(read, source[KEYS.records], used) : [];
    const consumer = step.serves === undefined ? undefined : executionInput(this.run, step.serves);
    const needing = consumer === undefined ? undefined : planStep(this.run, consumer.step);
    const reason = unconfirmed !== undefined ? stops.id_not_confirmed : candidates.length === 0 ? stops.no_match : stops.several_matches;
    let question = matchQuestion({ step, source, read, shown, spec, unconfirmed, suggestion, everything, candidateCount: candidates.length, offeredCount: offered.length, unreturned, needing,
      hasReader: !this.run.sent && candidates.length === 0 && unconfirmed === undefined && spec.id === undefined && this.deps.corpus.readers(source).length > 0 });
    if (step.repeat !== undefined && item !== undefined && this.run.items?.includes(item)) question = {
      ...question, facts: { ...question.facts, request_item: item.index, selection_scope: choiceScope(this.run, item, step), item: item.name,
        selection_spec: { ...(spec.match === undefined ? {} : { match: { ...spec.match } }), ...(spec.id === undefined ? {} : { id: spec.id }) } },
    };
    return new RunStop(reason, question.ask, offered.length > limits.candidate_preview_size ? { ...question, lookup: { step: step.key, ...(spec.match === undefined ? {} : { match: spec.match }), ...(spec.id === undefined ? {} : { id: spec.id }) } } : question);
  }

  private unreturned(read: ListRead, records: string, members: readonly string[]): string[] {
    if (read.records.length === 0 || !read.complete) return [];
    return members.filter((member) => read.records.every((record) => memberValues(record, records, member).every((value) => value === undefined || value === null)));
  }

  private notReturned(collection: string, records: string, members: readonly string[], read: number, rest = ""): RunStop {
    const names = members.map((member) => shortMember(records, member));
    return new RunStop(stops.member_not_returned, interleave(texts.condition_member_not_returned, [collection, names.join(texts.list_separator), String(read)]) + rest, undefined, undefined, { list: collection, members_not_returned: names, records_read: read });
  }

  private async select(step: PlanStep, source: IdentitySource, read: ListRead): Promise<Selection> {
    return this.selection(step, source, read, await this.matching(step, source, read), source[KEYS.scope] === listScopes.caller);
  }

  async matching(step: PlanStep, source: IdentitySource, read: ListRead, given?: readonly SetCondition[], scope?: number, context?: NestedContext): Promise<Matching> {
    const setInput = executionInput(this.run, step.key);
    const stated: readonly SetCondition[] = given ?? (setInput?.binding?.kind === bindings.set ? setInput.binding.where : []);
    const leaves = conditionLeaves(stated);
    const where = leaves.filter((condition) => condition.compare !== compareModes.child_list);
    const keyOf = (condition: SetCondition): string => canonicalJson([step.key, scope ?? null, condition.ref]);
    if (!read.complete) throw this.incomplete(source[KEYS.collection], read);
    const resolved = new Map(context?.conditionValues);
    for (const condition of where.flatMap((entry) => [entry, ...entry.alternatives?.of ?? []])) {
      if (condition.token !== undefined && condition.resource_step !== undefined) {
        const picked = this.tokens.token(condition.token, condition.ref, condition.resource_operation ?? "");
        resolved.set(condition.resource_step, picked.value);
        if (!this.run.selections.has(condition.resource_step)) this.run.selections.set(condition.resource_step, chosen(picked));
        continue;
      }
      if (condition.resource_step === undefined) continue;
      const selection = this.run.selections.get(condition.resource_step);
      if (selection !== undefined && !resolved.has(condition.resource_step)) resolved.set(condition.resource_step, selection.identities[0]!);
    }
    const unavailable = (record: unknown): ReadonlySet<string> => {
      const origin = recordOrigin(this.run, record);
      return new Set(origin === undefined ? [] : leaves.filter((condition) => condition.child === undefined && conditionMembers(condition).some((member) => !origin.members.has(member))).map((condition) => condition.member));
    };
    const unsupplied = (record: unknown): boolean => unavailable(record).size > 0;
    const grouped = stated.some((condition) => condition.branches !== undefined);
    const undecided = grouped ? [] : read.records.filter(unsupplied).map((record) => recordName(record, source));
    const pending = where.filter((entry) => entry.resource_step !== undefined && !resolved.has(entry.resource_step));
    let records = read.records.filter((record) => grouped || !unsupplied(record));
    const perRecord = new Map<unknown, Map<string, JsonValue | undefined>>();
    if (pending.length) {
      for (const condition of pending) {
        const eligible = records.filter((record) => selectionTruth(record, source[KEYS.records], stated, resolved, new Map(), new Set([...unavailable(record), ...pending.map((entry) => entry.member)])) !== false);
        const targets = await this.perRecordTargets(source, eligible, condition, keyOf(condition), context);
        if (targets === undefined) continue;
        for (const [record, target] of targets) perRecord.set(record, new Map([...(perRecord.get(record) ?? resolved), [condition.resource_step!, target]]));
      }
    }
    const children = new Map<string, ReadonlyMap<unknown, boolean | undefined>>();
    for (const condition of leaves) if (condition.child !== undefined) {
      const outcome = await this.childMatches(source, records.filter((record) => selectionTruth(record, source[KEYS.records], stated, perRecord.get(record) ?? resolved, new Map(), unavailable(record)) !== false), condition, keyOf(condition), context);
      const kept = new Set(outcome.kept);
      const uncertain = new Set(outcome.undecided);
      children.set(condition.ref, new Map(read.records.map((record) => [record, uncertain.has(record) ? undefined : kept.has(record)])));
    }
    const truths = new Map(records.map((record) => [record, selectionTruth(record, source[KEYS.records], stated, perRecord.get(record) ?? resolved, children, unavailable(record))]));
    const unresolved = [...truths].filter(([, truth]) => truth === undefined).map(([record]) => recordName(record, source));
    undecided.push(...unresolved);
    records = records.filter((record) => truths.get(record) === true);
    if (unresolved.length && executionGoals(this.run).some((goal) => goal.effect === effects.write)) throw new RunStop(stops.child_list_unreadable, interleave(texts.undecided, [String(undecided.length)]), undefined, undefined, { undecided });
    this.unreadable(read.records, source[KEYS.records], stated);
    for (const condition of leaves) {
      this.run.childMatches?.delete(keyOf(condition));
      this.run.recordConditions?.delete(keyOf(condition));
    }
    const member = setInput === undefined ? undefined : this.catalog.memberDocument(setInput);
    const selectedBy = where.map((condition) => condition.member);
    const excluded: Excluded[] = [];
    const rules = member?.[KEYS.records];
    for (const [taken, requirement] of [...(rules?.[KEYS.requires] ?? []).map((entry) => [true, entry] as const), ...(rules?.[KEYS.excludes] ?? []).map((entry) => [false, entry] as const)]) {
      const keep = records.filter((record) => executionAccepted(record, source[KEYS.records], requirement, taken));
      const kept = new Set(keep);
      const dropped = records.filter((record) => !kept.has(record));
      if (dropped.length) excluded.push({ member: shortMember(source[KEYS.records], requirement[KEYS.member]), values: requirement[KEYS.values], names: dropped.map((record) => recordName(record, source, selectedBy)), taken, reason: rules![KEYS.reason] });
      records = keep;
    }
    return { records, where: stated, undecided, ...(excluded.length ? { excluded } : {}) };
  }

  private selection(step: PlanStep, source: IdentitySource, read: ListRead, found: Matching, callerScoped: boolean): Selection {
    const { records, where, undecided, excluded, unverified } = found;
    const selectedBy = where.map((condition) => condition.member);
    this.unreadableStop(source[KEYS.collection]);
    const unreadable = this.run.unreadable.filter((entry) => entry.count > 0);
    const gone = this.run.gone;
    this.unmatchedValues(source, read, where);
    if (records.length === 0) {
      this.run.selections.set(step.key, { records, identities: [], names: [], read, ...(unverified?.length ? { unverified } : {}), ...(undecided.length ? { undecided } : {}) });
      const seen = where.filter((condition) => condition.value !== undefined || fragmentSays(condition) !== undefined).map((condition) => {
        const values = [...new Set(read.records.flatMap((record) => memberValues(record, source[KEYS.records], condition.member)).filter((value) => value !== undefined && value !== null).map(String))];
        const member = shortMember(source[KEYS.records], condition.member);
        const plain = typeof condition.value === "string" && condition.compare === compareModes.value && condition.tests === undefined ? normalized(condition.value) : "";
        const holding = plain.length ? values.filter((value) => normalized(value).includes(plain)) : [];
        const fragments = step.list?.[KEYS.conditions].find((entry) => entry[KEYS.member] === condition.member)?.[KEYS.basis] === undefined;
        const hint = holding.length ? interleave(texts.part_of_text, [member, JSON.stringify(condition.value), String(read.records.filter((record) => memberValues(record, source[KEYS.records], condition.member).some((value) => typeof value === "string" && normalized(value).includes(plain))).length)]) + (fragments ? texts.part_of_text_remedy : "") : "";
        const ordered = [...holding, ...values.filter((value) => !holding.includes(value))];
        return hint + (ordered.length ? interleave(texts.values_seen, [member, ordered.slice(0, limits.max_values_seen).join(texts.list_separator)]) : "");
      }).join("");
      const left = (excluded ?? []).map((entry) => texts.sentence_separator + excludedSays(entry)).join("")
        + unreadable.map((entry) => texts.sentence_separator + unreadableSays(entry)).join("") + (gone.length ? texts.sentence_separator + goneSays(gone) : "");
      const lacking = this.unreturned(read, source[KEYS.records], conditionLeaves(where).filter((condition) => condition.compare !== compareModes.child_list && !absentOnly(condition)).flatMap(conditionMembers));
      if (lacking.length) throw this.notReturned(source[KEYS.collection], source[KEYS.records], lacking, read.records.length, (callerScoped ? texts.caller_scope : "") + kinSummary(read) + left);
      const none = (unverified?.length ? texts.no_verified_matches : interleave(texts.empty_set, [source[KEYS.collection]])) + (callerScoped ? texts.caller_scope : "") + kinSummary(read) + (undecided.length ? interleave(texts.undecided, [String(undecided.length)]) : "") + left + seen;
      const scope = this.run.plan.sets?.find((set) => set.ref === step.key || set.outer === step.key || set.ancestors?.includes(step.key));
      const independent = (this.run.plan.sets?.length ?? 0) > 1 && read.complete && kinComplete(read) && !unverified?.length && undecided.length === 0;
      if (!independent && executionGoals(this.run).some((goal) => goal.effect === effects.write && (!scope || goal.repeat === scope.ref))) throw new RunStop(stops.empty_set, none, undefined, undefined, unverified?.length ? { unverified: [...unverified] } : undefined);
      this.run.notes.push(none);
      return { records, identities: [], names: [], read, ...(unverified?.length ? { unverified } : {}), ...(undecided.length ? { undecided } : {}) };
    }
    return {
      records, identities: records.map((record) => sentIdentity(source, (member) => this.inputs.bound(record, source[KEYS.records], member, step.key)) ?? null),
      names: records.map((record) => recordName(record, source, selectedBy)), read, ...(unverified?.length ? { unverified } : {}), ...(excluded === undefined ? {} : { excluded }), ...(undecided.length ? { undecided } : {}),
      ...(unreadable.length ? { unreadable } : {}), ...(gone.length ? { gone: [...gone] } : {}),
    };
  }

  private unmatchedValues(source: IdentitySource, read: ListRead, where: readonly SetCondition[]): void {
    for (const condition of conditionLeaves(where)) {
      const stated = (condition.alternatives?.of ?? []).filter((alternative) => (alternative.value !== undefined || fragmentSays(alternative) !== undefined) && alternative.compare !== compareModes.fixed_values);
      const missing = stated.filter((alternative) => !read.records.some((record) => carried(record, source[KEYS.records], condition.coalesce === undefined ? alternative : { ...alternative, coalesce: condition.coalesce })));
      const groups = [
        { unmatched: missing.flatMap((alternative) => fragmentSays(alternative) ?? []), excluded: texts.exclusion_fragment_unmatched, included: texts.included_fragment_unmatched },
        { unmatched: missing.filter((alternative) => fragmentSays(alternative) === undefined).map((alternative) => JSON.stringify(alternative.value)), excluded: texts.exclusion_unmatched, included: texts.included_unmatched },
      ];
      const member = shortMember(source[KEYS.records], condition.member);
      for (const group of groups.filter((entry) => entry.unmatched.length)) {
        const stop = [source[KEYS.collection], member, group.unmatched.join(texts.list_separator)];
        if (!excludesValues(condition.alternatives?.operator)) { this.run.notes.push(interleave(group.included, stop)); continue; }
        const local = (entry: SetCondition): boolean => entry !== condition && entry.resource_step === undefined && !(entry.alternatives?.of ?? []).some((alternative) => alternative.resource_step !== undefined);
        const others = where.filter(local);
        const meeting = read.records.filter((record) => satisfies(record, source[KEYS.records], others, new Map()));
        const valuesOf = (records: readonly unknown[]): string[] => records.flatMap((record) => memberValues(record, source[KEYS.records], condition.member)).filter((value) => value !== undefined && value !== null).map(String);
        const values = [...new Set([...valuesOf(meeting), ...valuesOf(read.records)])];
        const seen = values.length ? interleave(texts.values_seen, [member, values.slice(0, limits.max_values_seen).join(texts.list_separator)]) : "";
        const scope = where.length > 1 ? interleave(texts.exclusion_scope_others, [String(meeting.length)]) : texts.exclusion_scope_all;
        throw new RunStop(stops.exclusion_unmatched, interleave(group.excluded, [...stop, scope]) + seen);
      }
    }
  }

  async nestedSelection(inner: string, outer: string): Promise<readonly OuterRecord[] | undefined> {
    const step = planStep(this.run, sourceRef(this.run, inner));
    const source = step?.source;
    const outerSource = planStep(this.run, sourceRef(this.run, outer))?.source;
    const selected = this.run.selections.get(outer);
    if (step === undefined || source === undefined || outerSource === undefined || selected === undefined) return undefined;
    const existing = this.run.selections.get(inner)?.owners;
    if (existing) return existing;
    const progress: NestedSelectionProgress = this.run.nestedSelection ??= {
      cursor: 0, unverified: [...selected.unverified ?? []], owners: [], reads: [], readFor: [], found: { records: [], where: [], undecided: [], excluded: [] },
    };
    const { owners, reads, readFor, found } = progress;
    for (; progress.cursor < selected.records.length; progress.cursor += 1) {
      executionWorkBudget(this.signal);
      const index = progress.cursor;
      const record = selected.records[index];
      const parent = selected.owners?.[index];
      const name = selected.names[index] ?? "";
      const owner: OuterRecord = { ref: outer, record, identity: selected.identities[index]!, name: parent ? interleave(texts.nested_item, [name, parent.name]) : name, ...(parent ? { outer: parent } : {}) };
      const context: NestedContext = { index, name: owner.name, setRef: inner, outer: owner, steps: new Map(), conditionValues: new Map(), unverified: progress.unverified };
      const missed = this.waited(step).some((key) => {
        const producer = resultItem(this.run, context, key);
        return producer !== undefined && (producer.withheld !== undefined || executionFailedRecord(this.run, producer));
      });
      if (missed || !await this.resolveNestedConditions(inner, context)) continue;
      let read: ListRead;
      try { read = step.held === undefined ? await this.lookup(step, source, context) : this.heldRead(step.held, context); }
      catch (error) {
        if (this.parentGone(error, { record: owner.record, name: owner.name, id: owner.identity }, source[KEYS.collection])) continue;
        if (error instanceof RunStop && error.outcome !== undefined && !pausing.includes(error.reason)) throw new RunStop(error.reason, interleave(texts.nested_read_stopped, [source[KEYS.collection], outerSource[KEYS.collection], owner.name]) + error.detail, undefined, error.outcome, error.facts);
        throw error;
      }
      const matched = await this.matching(step, source, read, undefined, index, context);
      reads.push(read);
      readFor.push(owner);
      found.where = matched.where;
      for (const name of matched.undecided) found.undecided.push(name);
      for (const excluded of matched.excluded ?? []) found.excluded.push(excluded);
      for (const match of matched.records) { found.records.push(match); owners.push(owner); }
    }
    const kin = reads.flatMap((read) => read.in_kind ?? []);
    const all: ListRead = { records: reads.flatMap((read) => read.records), complete: true, first_page_only: false, pages: reads.reduce((count, read) => count + read.pages, 0), ...(kin.length ? { in_kind: kin } : {}), parents: reads.flatMap((read, index) => read.records.map(() => ({ name: readFor[index]!.name, id: readFor[index]!.identity }))) };
    const excluded = new Map<string, Excluded & { names: string[] }>();
    for (const entry of found.excluded) {
      const key = canonicalJson([entry.member, entry.values, entry.taken, entry.reason]);
      const group = excluded.get(key) ?? { ...entry, names: [] };
      for (const name of entry.names) group.names.push(name);
      excluded.set(key, group);
    }
    const { excluded: _excluded, ...matched } = found;
    this.run.selections.set(inner, { owners, ...this.selection(step, source, all, { ...matched, unverified: progress.unverified, ...(excluded.size ? { excluded: [...excluded.values()] } : {}) }, source[KEYS.scope] === listScopes.caller || outerSource[KEYS.scope] === listScopes.caller) });
    delete this.run.nestedSelection;
    return owners;
  }

  private async resolveNestedConditions(inner: string, context: NestedContext): Promise<boolean> {
    const binding = (executionInput(this.run, inner) ?? executionInput(this.run, sourceRef(this.run, inner)))?.binding;
    if (binding?.kind !== bindings.set) return true;
    for (const group of conditionLeaves(binding.where)) {
      for (const condition of group.alternatives?.of ?? [group]) {
        if (condition.resource_step === undefined || condition.token !== undefined) continue;
        const step = planStep(this.run, condition.resource_step);
        const resource = step?.source;
        if (step === undefined || resource === undefined) throw new RunStop(stops.child_list_unreadable, condition.ref);
        if (this.run.plan.inputs.some((input) => input.step === step.key && input.binding?.kind === bindings.record_member)) continue;
        let matches: readonly unknown[];
        try {
          const read = await this.lookup(step, resource, context);
          if (!read.complete) throw this.incomplete(resource[KEYS.collection], read);
          matches = lookupCandidates(read.records, resource, step.condition_match ?? {}, await this.narrowing(resource), this.constraints(step, resource, context));
        } catch (error) {
          if (this.deniedLookup(error, step.operation, context)) return false;
          throw error;
        }
        if (matches.length > 1) throw new RunStop(stops.record_condition_ambiguous, interleave(texts.record_condition_ambiguous, [context.name, resource[KEYS.collection], matches.map((record) => recordName(record, resource)).join(texts.list_separator)]));
        context.conditionValues.set(step.key, matches.length ? this.inputs.bound(matches[0], resource[KEYS.records], resource[KEYS.identity], step.key) as JsonValue : undefined);
      }
    }
    return true;
  }

  private deniedLookup(error: unknown, operation: string, context?: NestedContext, record?: { name: string; id: JsonValue }): boolean {
    if (!context || !(error instanceof RunStop) || pausing.includes(error.reason)) return false;
    const status = error.outcome?.http_status ?? error.facts?.http_status;
    if (status !== codes.access_denied_status) return false;
    const owner = { name: context.outer.name, id: context.outer.identity };
    context.unverified.push({ owner, ...(record ? { record } : {}), operation, http_status: status });
    return true;
  }

  private parentGone(error: unknown, parent: GoneParent, list: string): boolean {
    const { record, name, id } = parent;
    const outcome = error instanceof RunStop ? error.outcome : undefined;
    if (outcome === undefined || outcome.status !== invoked.failed || !limits.parent_gone.http_statuses.includes(outcome.http_status ?? 0)) return false;
    const code = outcome.error?.[errorMembers.error_code] ?? outcome.error?.[errorMembers.code];
    if (goneBefore(this.run, parent, list)) return true;
    markGone(this.run, parent, list);
    this.run.gone.push({ name, id, list, ...(outcome.http_status === undefined ? {} : { http_status: outcome.http_status }), ...(typeof code === "string" ? { error_code: code } : {}) });
    this.run.notes.push(interleave(texts.parent_gone_note, [name, list, String(outcome.http_status)]));
    return true;
  }

  private unreadable(records: readonly unknown[], address: string, where: readonly SetCondition[]): void {
    const checked = new Set<string>();
    for (const condition of conditionLeaves(where)) {
      if (condition.compare !== compareModes.date && condition.compare !== compareModes.number || condition.tests?.some((test) => test.operator === "present")) continue;
      for (const path of conditionMembers(condition)) {
        const key = canonicalJson([condition.compare, path]);
        if (checked.has(key)) continue;
        checked.add(key);
        const eligible = condition.coalesce === undefined ? records : records.filter((record) => suppliedMember(record, address, condition) === path);
        const present = eligible.flatMap((record) => memberValues(record, address, path)).filter((value) => value !== undefined && value !== null);
        const bad = present.filter((value) => !readable(condition.compare, value));
        const member = shortMember(address, path);
        const known = this.run.unreadable.findIndex((entry) => entry.member === member && entry.compare === condition.compare);
        const before = known < 0 ? undefined : this.run.unreadable[known];
        const entry = { member, compare: condition.compare, count: bad.length + (before?.count ?? 0), present: present.length + (before?.present ?? 0), example: (before?.example ?? bad[0] ?? null) as JsonValue };
        if (known < 0) this.run.unreadable.push(entry); else this.run.unreadable[known] = entry;
      }
    }
  }

  private unreadableStop(collection: string): void {
    const all = this.run.unreadable.find((entry) => entry.count > 0 && entry.count === entry.present);
    if (all !== undefined) throw new RunStop(stops.values_unreadable, interleave(texts.values_unreadable, [all.member, collection, texts.compared_as[all.compare as "date" | "number"], String(all.count), JSON.stringify(all.example)]), undefined, undefined, { member: all.member, compare: all.compare, records: all.count, example: all.example });
  }

  private async recordValues(step: PlanStep, source: IdentitySource, record: unknown, item?: RunItem): Promise<{ readonly entries: MemberValue[]; readonly values: Record<string, unknown> }> {
    const entries: MemberValue[] = [];
    for (const input of this.run.plan.inputs) {
      if (input.step !== step.key) continue;
      const value = input.binding?.kind === bindings.record_member ? this.inputs.bound(record, source[KEYS.records], input.binding.member, input.ref) : this.inputs.resolveBinding(input, input.binding, item);
      if (value !== undefined) entries.push({ member: input.member, value });
    }
    return { entries, values: assemble(entries, await this.catalog.slots(step.operation)) };
  }

  private async childMatches(source: IdentitySource, records: readonly unknown[], condition: SetCondition, key: string, context?: NestedContext): Promise<{ kept: unknown[]; undecided: unknown[] }> {
    const child = condition.child;
    const step = child === undefined ? undefined : planStep(this.run, child.step);
    const list = step?.list;
    if (child === undefined || step === undefined || list === undefined || list[KEYS.records] !== child.records) throw new RunStop(stops.child_list_unreadable, interleave(texts.child_list_unreadable, [condition.ref]));
    const collection = this.deps.corpus.operation(step.operation)?.path ?? step.operation;
    const saved = executionTracksRecordSelection(this.run) ? this.run.childMatches ??= new Map() : undefined;
    const progress: ChildMatchProgress = saved?.get(key) ?? { cursor: 0, kept: [], undecided: [], seen: [], parents: [] };
    saved?.set(key, progress);
    const { kept, seen, parents } = progress;
    if (progress.reported === true) return { kept, undecided: progress.undecided };
    for (; progress.cursor < records.length; progress.cursor += 1) {
      executionWorkBudget(this.signal);
      const record = records[progress.cursor];
      const { entries, values } = await this.recordValues(step, source, record, context);
      let read: ListRead;
      try { read = await this.lists.readList(step.operation, list[KEYS.records], list[KEYS.paging], values, entries); }
      catch (error) {
        const name = recordName(record, source);
        const id = recordIdentity(record, source) ?? null;
        if (this.parentGone(error, { record, name, id }, collection) || child.count === undefined && child.latest === undefined && this.deniedLookup(error, step.operation, context, { name, id })) continue;
        if (error instanceof RunStop && error.outcome !== undefined && !pausing.includes(error.reason)) {
          throw new RunStop(error.reason, interleave(texts.child_read_stopped, [collection, source[KEYS.collection], name, String(id), error.detail]), undefined, error.outcome, { ...error.facts, list: collection, parent: { name, id } });
        }
        throw error;
      }
      const parent = { name: context ? interleave(texts.nested_item, [recordName(record, source), context.name]) : recordName(record, source), id: recordIdentity(record, source) ?? null };
      for (const result of read.records) {
        seen.push(result);
        parents.push(parent);
      }
      this.unmatchedValues({ ...source, records: child.records, collection }, read, child.where);
      const evaluated = evaluateChildren(condition, read.records, read.complete);
      this.unreadable(child.latest === undefined ? read.records : evaluated.meeting, list[KEYS.records], child.where);
      const meeting = evaluated.meeting;
      if (record !== null && typeof record === "object") {
        const members = [...new Set([...list[KEYS.show], ...evidenceMembers(child.where), ...(child.distinct_by === undefined ? [] : [child.distinct_by]), ...(child.latest === undefined ? [] : [child.latest.member])])];
        this.run.matched.set(record, [...(this.run.matched.get(record) ?? []).filter((entry) => entry.condition_ref !== condition.ref), { condition_ref: condition.ref, list: step.name, count: evaluated.matching, records: meeting.slice(0, limits.max_matched_shown).map((candidate) => {
          const fallback = fallbackEvidence(candidate, list[KEYS.records], child.where);
          return { ...recordShow(candidate, list[KEYS.records], members), ...(fallback.length ? { coalesce: fallback } : {}) } as JsonObject;
        }),
          ...(evaluated.minimum === undefined ? {} : { says: interleave(evaluated.minimum === evaluated.maximum ? texts.condition_says.exact_count : texts.condition_says.lower_bound, [String(evaluated.minimum)]), lower_bound: evaluated.minimum, upper_bound: Number.isFinite(evaluated.maximum) ? evaluated.maximum! : null }),
          ...(child.distinct_by === undefined ? {} : { distinct_count: evaluated.minimum!, missing_values: evaluated.missing! }),
          ...(child.latest === undefined ? {} : { ordering: child.latest as unknown as JsonObject }),
          outcome: evaluated.truth === undefined ? "undetermined" : evaluated.truth ? "match" : "no_match",
        }]);
      }
      if (evaluated.truth === undefined && child.count === undefined && child.latest === undefined) throw this.incomplete(collection, read);
      if (evaluated.truth === undefined) progress.undecided.push(record);
      if (evaluated.truth === true) kept.push(record);
    }
    const lacking = this.unreturned({ records: seen, complete: true, first_page_only: false, pages: 0 }, list[KEYS.records], conditionLeaves(child.where).filter((entry) => !absentOnly(entry)).flatMap(conditionMembers));
    const before = this.run.childReads.get(step.key);
    this.run.childReads.set(step.key, { step: step.key, reads: records.length + (before?.reads ?? 0), records_read: seen.length + (before?.records_read ?? 0), parents_read: records.length + (before?.parents_read ?? 0), parents_matched: kept.length + (before?.parents_matched ?? 0), records: [...before?.records ?? [], ...seen], parents: [...before?.parents ?? [], ...parents] });
    if (lacking.length) throw this.notReturned(collection, list[KEYS.records], lacking, seen.length);
    progress.reported = true;
    return { kept, undecided: progress.undecided };
  }

  private async perRecordTargets(source: IdentitySource, records: readonly unknown[], condition: SetCondition, key: string, context?: NestedContext): Promise<Map<unknown, JsonValue> | undefined> {
    const step = planStep(this.run, condition.resource_step!);
    const resource = step?.source;
    if (step === undefined || resource === undefined) return undefined;
    const saved = executionTracksRecordSelection(this.run) ? this.run.recordConditions ??= new Map() : undefined;
    const progress: RecordConditionProgress = saved?.get(key) ?? { cursor: 0, targets: new Map() };
    saved?.set(key, progress);
    const { targets } = progress;
    for (; progress.cursor < records.length; progress.cursor += 1) {
      executionWorkBudget(this.signal);
      const record = records[progress.cursor];
      if (memberValues(record, source[KEYS.records], condition.member).every((value) => value === undefined || value === null)) continue;
      const { entries, values } = await this.recordValues(step, source, record, context);
      let read: ListRead;
      try {
        read = this.unique(await this.lists.readList(step.operation, resource[KEYS.records], resource[KEYS.paging], values, entries), resource, step);
        if (context && !read.complete) throw this.incomplete(resource[KEYS.collection], read);
      } catch (error) {
        if (this.deniedLookup(error, step.operation, context, { name: recordName(record, source), id: recordIdentity(record, source) ?? null })) continue;
        throw error;
      }
      const spec = step.condition_match ?? {};
      const candidates = lookupCandidates(read.records, resource, spec, await this.narrowing(resource), []);
      if (candidates.length === 0 && !read.complete) throw this.incomplete(resource[KEYS.collection], read);
      if (candidates.length === 0) continue;
      if (candidates.length > 1 || !read.complete) {
        throw new RunStop(stops.record_condition_ambiguous, interleave(texts.record_condition_ambiguous, [recordName(record, source), resource[KEYS.collection], candidates.map((candidate) => recordName(candidate, resource)).join(texts.list_separator)]));
      }
      targets.set(record, memberValue(candidates[0], resource[KEYS.records], resource[KEYS.identity]) as JsonValue);
    }
    return targets;
  }

  ownSelections(goals: readonly PlanStep[], items: readonly RunItem[]): void {
    for (const goal of goals) {
      const gathered = this.run.ownReads.get(goal.key);
      if (goal.own === undefined || gathered === undefined) continue;
      const due = items.filter((item) => appliesToItem(goal, item) && item.withheld === undefined && runsOnce(this.run, goal.key) === (item === this.run.once));
      const every = due.every((item) => gathered.has(item.index));
      const reads = [...gathered.values()];
      const kin = reads.flatMap((entry) => entry.read.in_kind ?? []);
      const all: ListRead = {
        records: reads.flatMap((entry) => entry.read.records), complete: reads.every((entry) => entry.read.complete), first_page_only: reads.some((entry) => entry.read.first_page_only),
        pages: reads.reduce((count, entry) => count + entry.read.pages, 0), ...(kin.length ? { in_kind: kin } : {}),
        ...(due.length > 1 ? { parents: reads.flatMap((entry) => entry.read.records.map(() => entry.parent)) } : {}),
      };
      const excluded = reads.flatMap((entry) => entry.excluded ?? []);
      const found: Matching = { records: reads.flatMap((entry) => entry.records), where: goal.own.where.filter((condition) => condition.compare !== compareModes.child_list), undecided: reads.flatMap((entry) => entry.undecided), ...(excluded.length ? { excluded } : {}) };
      if (!every && found.records.length === 0) continue;
      try { this.run.selections.set(goal.key, this.selection(goal, goal.own.source, all, found, false)); }
      catch (error) {
        if (!(error instanceof RunStop) || every) throw error;
      }
    }
  }

  holds(goal: PlanStep): boolean {
    return this.run.plan.steps.some((step) => step.held === goal.key);
  }

  private heldRead(holder: string, context: NestedContext): ListRead {
    const records = resultItem(this.run, context, holder)?.steps.get(holder)?.held ?? [];
    return { records, complete: true, first_page_only: false, pages: 0 };
  }

  async relatedSelection(relation: NonNullable<NonNullable<Plan["set"]>["relations"]>[number]): Promise<void> {
    const { parent, child } = relation;
    const edge = canonicalJson(relation);
    if (this.relatedEdges.has(edge)) return;
    const native = [...relation.ancestors ?? [], child];
    for (let index = 1; index < native.length; index++) await this.nestedSelection(native[index]!, native[index - 1]!);
    const step = planStep(this.run, sourceRef(this.run, child));
    let selected = this.run.selections.get(child);
    if (selected === undefined && step !== undefined) {
      await this.resolveStep(step);
      selected = this.run.selections.get(step.key);
    }
    const parents = this.run.selections.get(parent);
    const unresolved = (pair?: { readonly parent: string; readonly child: string }): RunStop => new RunStop(stops.relationship_unresolved, texts.relationship_unresolved, undefined, undefined, { parent, child, ...(pair === undefined ? {} : { pair }) });
    if (selected === undefined || parents === undefined) throw unresolved();
    const ownerValues = (owner: OuterRecord | undefined): Map<string, JsonValue> => {
      const values = new Map<string, JsonValue>();
      for (let at = owner; at; at = at.outer) values.set(sourceRef(this.run, at.ref), at.identity);
      return values;
    };
    const parentRefs = new Set((parents.owners ?? []).flatMap((owner) => [...ownerValues(owner).keys()]));
    const childRefs = new Set((selected.owners ?? []).flatMap((owner) => [...ownerValues(owner).keys()]));
    const common = [...parentRefs].filter((ref) => childRefs.has(ref)).sort();
    const scopeKey = (selection: Selection, index: number): string => {
      const values = ownerValues(selection.owners?.[index]);
      return canonicalJson(common.map((ref) => [ref, values.get(ref) ?? null]));
    };
    const grouped = (selection: Selection, indices: readonly number[]): Map<string, number[]> => {
      const groups = new Map<string, number[]>();
      for (const index of indices) {
        const key = scopeKey(selection, index);
        const group = groups.get(key) ?? [];
        group.push(index);
        groups.set(key, group);
      }
      return groups;
    };
    const records: unknown[] = [];
    const identities: JsonValue[] = [];
    const names: string[] = [];
    const owners: OuterRecord[] = [];
    const seen = new Set<string>();
    const append = (outer: number, inner: number): void => {
      const key = canonicalJson([outer, inner]);
      if (seen.has(key)) return;
      seen.add(key);
      records.push(selected!.records[inner]);
      identities.push(selected!.identities[inner]!);
      names.push(selected!.names[inner] ?? "");
      owners.push({ ref: parent, record: parents.records[outer], identity: parents.identities[outer]!, name: parents.names[outer] ?? "", ...(parents.owners?.[outer] === undefined ? {} : { outer: parents.owners[outer] }) });
    };
    if (relation.pairs === undefined) {
      const children = grouped(selected, [...selected.records.keys()]);
      for (const outer of parents.records.keys()) for (const inner of children.get(scopeKey(parents, outer)) ?? []) append(outer, inner);
    } else {
      const endpoints = (selection: Selection, value: string): Map<string, number[]> => {
        const exact = selection.identities.flatMap((identity, index) => String(identity) === value ? [index] : []);
        return grouped(selection, exact.length ? exact : selection.names.flatMap((name, index) => normalized(name) === normalized(value) ? [index] : []));
      };
      for (const pair of relation.pairs) {
        const left = endpoints(parents, pair.parent);
        const right = endpoints(selected, pair.child);
        if (!left.size || left.size !== right.size) throw unresolved(pair);
        for (const [key, outer] of left) {
          const inner = right.get(key);
          if (outer.length !== 1 || inner?.length !== 1) throw unresolved(pair);
          append(outer[0]!, inner[0]!);
        }
      }
    }
    this.run.selections.set(child, { ...selected, records, identities, names, owners });
    this.relatedEdges.add(edge);
  }
}
