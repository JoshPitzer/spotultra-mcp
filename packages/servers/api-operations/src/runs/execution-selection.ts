import { RunSelectionMatching } from "./selection-matching.js";
import { RunSelectionTraversal } from "./selection-traversal.js";
import type { SelectionCapability, RunSelectionState, RunItemView } from "./state.js";

import { listLabel, conditionLeaves, conditionMembers, absentOnly, bindings, matchNames, noListFits, questionRef, roles, goalsBefore, selectSpec, stepSpec, valueKinds, type Answer, type PlanInput, type Question, type SelectSpec, type Plan, type PlanStep, type SetCondition } from "../planning/execution-contract.js";
import { canonicalJson, KEYS, catalogConfig, compareModes, executionConfig, interleave, isObject, type IdentitySource, type JsonValue } from "@spotultra/server-core";
import { appliesToItem, choiceItem, choiceScope, stepSourceKey, poolMembers, readElsewhere, recordDependent, sourceRef, runsOnce, planStep } from "./run-facts.js";
import { RunStop } from "./run-errors.js";
import { listScopes } from "./codes.js";
import { runsConfig } from "./config.js";
import { kinComplete, recordName, sendsDerived, sentIdentity } from "./match.js";
import type { Fits, ListRead, OuterRecord, OutsideList, ProbeRead, RecordToken, Selection } from "./types.js";
import type { RunnerDependencies } from "./runner-types.js";
import { chosenIn, RunTokens } from "./tokens.js";
import type { RunCatalog } from "./execution-catalog.js";
import { type RunInputs, Waiting } from "./execution-inputs.js";
import { firstFitting, unitedRead, type RunLists } from "./execution-lists.js";
import type { RunTransport } from "./execution-transport.js";
import { observedConditions } from "./selection-evidence.js";
import { emptySelectionExplanation, membersNotReturnedExplanation, outsideListExplanation, undecidedExplanation, unlistedNameExplanation, unverifiedSay } from "./selection-explanation.js";
import { RunSelectionLookup } from "./selection-lookup.js";
import { RunDefaultSelection } from "./selection-default.js";
import { executionInput, executionHeld, executionGoals, executionSelections } from "./execution-facts.js";
import { RunSelectionQuestions, unreturnedSelectionMembers, type PooledFit, type PooledList, type SelectionQuestionFacts } from "./selection-questions.js";
import type { ServedLookup } from "./match-question.js";
import { relateSelections, type Matching, type NestedContext } from "./selection-relations.js";

const { codes, texts } = runsConfig;

const stops = codes.stop_reasons;
const invoked = executionConfig.invoke.statuses;
const effects = catalogConfig.effects;

type Spec = Partial<Pick<SelectSpec, "token" | "id" | "match">>;

function heldSpec(token: RecordToken): Spec {
  return { id: String(token.value) };
}


export class RunSelection {
  private readonly matches: RunSelectionMatching;
  private readonly traversals: RunSelectionTraversal;
  private readonly questions: RunSelectionQuestions;
  private readonly lookups: RunSelectionLookup;
  private readonly defaults: RunDefaultSelection;
  private readonly waits = new Map<string, readonly string[]>();
  private readonly relatedEdges = new Set<string>();

  constructor(private readonly deps: Pick<RunnerDependencies, "corpus">, private readonly run: SelectionCapability, private readonly state: RunSelectionState, signal: AbortSignal, private readonly catalog: RunCatalog, private readonly inputs: RunInputs, lists: RunLists, transport: RunTransport, private readonly tokens: RunTokens) {
    this.questions = new RunSelectionQuestions(tokens);
    this.lookups = new RunSelectionLookup(deps, run, catalog, inputs, lists, transport, signal);
    this.defaults = new RunDefaultSelection(run, inputs, state);
    this.traversals = new RunSelectionTraversal(deps, run, state, signal, inputs, lists, this.lookups, {
      waited: (step) => this.waited(step),
      selection: (step, source, read, found, callerScoped) => this.selection(step, source, read, found, callerScoped),
      matching: (step, source, read, given, scope, context) => this.matching(step, source, read, given, scope, context),
      unmatchedValues: (source, read, where) => this.matches.unmatchedValues(source, read, where),
      unreadable: (records, address, where) => this.matches.unreadable(records, address, where),
    });
    this.matches = new RunSelectionMatching(run, state, catalog, this.lookups, tokens, this.traversals);
  }

  remember(ref: string, selection: Selection): void { this.state.remember(ref, selection); }

  private waited(step: PlanStep): readonly string[] {
    const known = this.waits.get(step.key);
    if (known !== undefined) return known;
    const found = step.role === roles.goal ? [] : goalsBefore(this.run.plan.steps, step.key);
    this.waits.set(step.key, found);
    return found;
  }

  async lookedUp(goal: PlanStep, item: RunItemView): Promise<boolean> {
    for (const step of this.run.plan.steps) {
      const waited = this.waited(step);
      if ((!waited.length && step.repeat === undefined) || executionSelections(this.run, step, this.state.item(item)).has(step.key) || !this.serves(step, goal)) continue;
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

  async resolveStep(step: PlanStep, item?: RunItemView, correction?: Answer): Promise<void> {
    if (step.source === undefined || readElsewhere(this.run, step)) return;
    const served = this.servedInput(step);
    const binding = served?.binding;
    const picks = this.run.picks.filter((pick) => pick.ref === questionRef(step) && (step.repeat === undefined ? pick.scope === undefined : item !== undefined && pick.scope === choiceScope(this.run, item, step)));
    const own = stepSpec(binding, step.key);
    const pool = poolMembers(this.run, step);
    const keptPick = binding?.kind === bindings.each ? undefined : picks.at(-1);
    const tokenKey = keptPick?.token ?? (own !== undefined ? own.token : step.condition_match?.token);
    const correcting = correction !== undefined;
    const held = !correcting && tokenKey !== undefined ? this.tokens.listed(tokenKey, step.key, pool, this.run.recheckTargets) : undefined;
    if (held !== undefined && step.repeat === undefined && !this.run.recheckTargets) { this.keep(step, item, chosenIn(held.token, pool)); return; }
    if (pool.length > 1) {
      const lists = held !== undefined ? [{ step: held.step, spec: heldSpec(held.token) }] : correcting ? this.corrected(step, pool, correction) : pool.map((entry) => ({ step: entry, spec: stepSpec(binding, entry.key) ?? {} }));
      this.keep(step, item, await this.pooled(step, lists, item, correcting));
      return;
    }
    const source = step.source;
    const perRecord = recordDependent(this.run, step.key);
    if (step.role === roles.condition && perRecord) return;
    if (served !== undefined && binding?.kind === bindings.defaulted) { this.keep(step, item, this.defaults.select(step, source, await this.listRead(step, item, correcting), served, binding, await this.recordMatcher(step, source, item), item)); return; }
    if (step.role === roles.selection) { this.keep(step, item, await this.select(step, source, await this.listRead(step, item, correcting))); return; }
    const matching = await this.recordMatcher(step, source, item);
    const specs: readonly Spec[] = correcting ? this.corrected(step, pool, correction).map((entry) => entry.spec) : held !== undefined ? [heldSpec(held.token)] : binding?.kind === bindings.each ? binding.elements : step.role === roles.condition ? (step.condition_match === undefined ? [] : [step.condition_match]) : own !== undefined ? [own] : [];
    const read = await this.listRead(step, item, correcting, specs.length ? (records) => specs.every((spec) => matching(records, spec).length > 0) : undefined);
    const consumerMember = served === undefined ? undefined : this.catalog.memberDocument(served);
    const selected: unknown[] = [];
    const outside: OutsideList[] = [];
    for (const selection of specs) {
      const picked = binding?.kind === bindings.each ? picks.findLast((pick) => canonicalJson(pick.selection ?? null) === canonicalJson({ ...(selection.match === undefined ? {} : { match: selection.match }), ...(selection.id === undefined ? {} : { id: selection.id }) })) : undefined;
      const selectedToken = picked?.token ?? selection.token;
      const token = selectedToken === undefined ? undefined : this.tokens.listed(selectedToken, step.key, pool, this.run.recheckTargets).token;
      if (token && step.repeat === undefined && !this.run.recheckTargets) { selected.push(token.record); continue; }
      const spec = token === undefined ? selection : heldSpec(token);
      const { read: within, fits: candidates } = firstFitting(read, (records) => matching(records, spec));
      if (!correcting && candidates.length === 0 && spec.id !== undefined && (step.if_unlisted ?? []).length > 0) {
        const accepted = await this.outsideList(step, source, within, spec.id, item);
        selected.push(accepted.record);
        outside.push(accepted.report);
        continue;
      }
      if (candidates.length !== 1 || !within.complete) throw this.matchQuestion(step, source, within, candidates, spec, item);
      selected.push(candidates[0]);
    }
    const consumerMany = consumerMember?.[KEYS.many];
    if (binding?.kind === bindings.each && consumerMany !== undefined) this.inputs.checkElements(served!, consumerMany, selected, this.inputs.splittable(served!));
    this.keep(step, item, { ...this.chosenRecords(step, step, selected, read, specs, item), ...(outside.length ? { outside_list: outside } : {}) });
  }

  private keep(step: PlanStep, item: RunItemView | undefined, selection: Selection): void {
    executionSelections(this.run, step, this.state.item(item)).set(step.key, selection);
  }

  async listRead(step: PlanStep, item: RunItemView | undefined, cached: boolean, fits?: Fits): Promise<ListRead> {
    const lookups = step.repeat !== undefined && item !== undefined ? this.state.item(item)!.lookups ??= new Map() : this.run.lookups;
    const held = cached ? lookups.get(step.key) : undefined;
    const kept = fits === undefined ? held : [held?.first, held].find((entry) => entry !== undefined && fits(entry.records));
    const read = kept ?? await this.lookups.read(step, step.source!, item, fits);
    lookups.set(step.key, read);
    return read;
  }

  private corrected(step: PlanStep, pool: readonly PlanStep[], answer: Answer): { readonly step: PlanStep; readonly spec: Spec }[] {
    const named = Object.keys(answer.match ?? {});
    const fitting = pool.length > 1 ? pool.filter((entry) => named.every((name) => matchNames(entry.source!).includes(name))) : pool;
    if (!fitting.length) noListFits(questionRef(step), pool.map((entry) => entry.source!));
    return fitting.map((entry) => ({ step: entry, spec: selectSpec(questionRef(step), answer, entry.source!, () => entry.list) }));
  }

  private chosenRecords(step: PlanStep, reading: PlanStep, records: readonly unknown[], read: ListRead, specs: readonly Spec[], item: RunItemView | undefined): Selection {
    const source = reading.source!;
    const identities = records.map((record) => sentIdentity(source, (member) => this.inputs.bound(record, source[KEYS.records], member, reading.key)) as JsonValue);
    const names = records.map((record) => this.selectedName(record, source));
    const unsendable = sendsDerived(source) ? records.find((_, index) => identities[index] === null) : undefined;
    if (unsendable !== undefined) {
      const index = records.indexOf(unsendable);
      const spec = specs[index] ?? {};
      throw this.questions.unsendable(step, source, unsendable, names[index]!, spec, this.questionFacts(step, source, item, [], undefined, spec));
    }
    return { records: [...records], identities, names, read };
  }

  private async pooled(step: PlanStep, entries: readonly { readonly step: PlanStep; readonly spec: Spec }[], item: RunItemView | undefined, correcting: boolean): Promise<Selection> {
    const lists: PooledList[] = [];
    const found: PooledFit[] = [];
    for (const entry of entries) {
      const source = entry.step.source!;
      const matching = await this.recordMatcher(entry.step, source, item);
      const list: PooledList = { step: entry.step, source, read: await this.listRead(entry.step, item, correcting, (records) => matching(records, entry.spec).length > 0), spec: entry.spec };
      lists.push(list);
      for (const record of matching(list.read.records, list.spec)) found.push({ list, record });
    }
    const [fit, ...more] = found;
    const spec = lists[0]?.spec ?? {};
    if (fit === undefined || more.length || lists.some((list) => !list.read.complete)) throw this.questions.pooled(step, lists, found, spec, this.questionFacts(step, step.source!, item, found.map((entry) => entry.record), undefined, spec));
    const list = stepSourceKey(fit.list.step);
    return { ...this.chosenRecords(step, fit.list.step, [fit.record], fit.list.read, [fit.list.spec], item), ...(list === undefined ? {} : { list }) };
  }

  async recordMatcher(step: PlanStep, source: IdentitySource, item?: RunItemView) {
    return this.matches.recordMatcher(step, source, item);
  }

  async matching(step: PlanStep, source: IdentitySource, read: ListRead, given?: readonly SetCondition[], scope?: number, context?: NestedContext): Promise<Matching> {
    return this.matches.matching(step, source, read, given, scope, context);
  }

  async nestedSelection(inner: string, outer: string): Promise<readonly OuterRecord[] | undefined> {
    return this.traversals.nestedSelection(inner, outer);
  }

  async restoreChoices(question: Question): Promise<Question> {
    const previousRead = question.facts?.read;
    if (question.lookup !== undefined || !isObject(previousRead) || typeof previousRead.step !== "string" || question.facts?.list_complete !== true) return question;
    const step = planStep(this.run, previousRead.step);
    const binding = executionInput(this.run, step?.serves ?? question.ref)?.binding;
    const own = binding?.kind === bindings.each ? binding.elements[0] ?? {} : stepSpec(binding, step?.key ?? question.ref);
    if (step?.source === undefined || own === undefined) return question;
    const item = this.state.item(choiceItem(this.run, question));
    const matching = await this.recordMatcher(step, step.source, item);
    const stated = question.facts?.selection_spec;
    const selection = isObject(stated) ? { ...(isObject(stated.match) ? { match: stated.match } : {}), ...(typeof stated.id === "string" ? { id: stated.id } : {}) } : own;
    const read = await this.lookups.read(step, step.source, item, (records) => matching(records, selection).length > 0);
    const restored = this.matchQuestion(step, step.source, read, matching(read.records, selection), selection, item, undefined, question);
    await this.tokens.written();
    return restored.question ?? question;
  }

  private selectedName(record: unknown, source: IdentitySource): string {
    const report = record !== null && typeof record === "object" ? this.run.unlisted.get(record) : undefined;
    if (report === undefined || report.name !== undefined) return report?.name ?? recordName(record, source);
    return unlistedNameExplanation(report.id);
  }

  private async outsideList(step: PlanStep, source: IdentitySource, read: ListRead, id: string, item?: RunItemView): Promise<{ readonly record: object; readonly report: OutsideList }> {
    const result = await this.lookups.probe(step, source, read, id, item);
    if ("tried" in result) throw this.matchQuestion(step, source, read, [], { id }, item, result.tried);
    this.run.unlisted.set(result.record, result.report);
    this.run.notes.push(outsideListExplanation(result.report));
    return result;
  }

  matchQuestion(step: PlanStep, source: IdentitySource, read: ListRead, candidates: readonly unknown[], spec: { readonly match?: Readonly<Record<string, JsonValue>>; readonly id?: string }, item?: RunItemView, unconfirmed?: readonly ProbeRead[], previousQuestion?: Question, full = false): RunStop {
    return this.questions.build(step, source, read, candidates, spec, this.questionFacts(step, source, item, candidates, unconfirmed, spec), unconfirmed, previousQuestion, full);
  }

  private questionFacts(step: PlanStep, source: IdentitySource, item: RunItemView | undefined, candidates: readonly unknown[], unconfirmed: readonly ProbeRead[] | undefined, spec: { readonly id?: string }): SelectionQuestionFacts {
    return {
      constraints: () => this.lookups.constraints(step, source, item),
      needing: () => this.needing(step),
      served: () => this.served(step, item),
      hasReader: () => !this.run.sent && candidates.length === 0 && unconfirmed === undefined && spec.id === undefined && this.deps.corpus.readers(source).length > 0,
      scope: () => step.repeat !== undefined && item !== undefined && this.run.items?.includes(item)
        ? { request_item: item.index, selection_scope: choiceScope(this.run, item, step), item: item.name } : undefined,
    };
  }

  private servedInput(step: PlanStep): PlanInput | undefined {
    return step.serves === undefined ? undefined : executionInput(this.run, step.serves);
  }

  private needing(step: PlanStep): PlanStep | undefined {
    const consumer = this.servedInput(step);
    return consumer === undefined ? undefined : planStep(this.run, consumer.step);
  }

  private served(step: PlanStep, item?: RunItemView): ServedLookup {
    return { kind: this.servedInput(step)?.kind ?? valueKinds.identity, open: !this.run.sent && (step.repeat === undefined || item === undefined) };
  }

  private unreturned(read: ListRead, records: string, members: readonly string[]): string[] {
    return unreturnedSelectionMembers(read, records, members);
  }

  private notReturned(collection: string, records: string, members: readonly string[], read: number, rest = ""): RunStop {
    const { names, detail } = membersNotReturnedExplanation(collection, records, members, read, rest);
    return new RunStop(stops.member_not_returned, detail, undefined, undefined, { list: collection, members_not_returned: names, records_read: read });
  }

  private async select(step: PlanStep, source: IdentitySource, read: ListRead): Promise<Selection> {
    return this.selection(step, source, read, await this.matching(step, source, read), source[KEYS.scope] === listScopes.caller);
  }

  private selection(step: PlanStep, source: IdentitySource, read: ListRead, found: Matching, callerScoped: boolean): Selection {
    const { records, where, undecided, excluded, unverified } = found;
    const selectedBy = where.map((condition) => condition.member);
    this.matches.unreadableStop(source[KEYS.collection]);
    const unreadable = this.run.unreadable.filter((entry) => entry.count > 0);
    const gone = this.run.gone;
    this.matches.unmatchedValues(source, read, where);
    if (records.length === 0) {
      this.state.remember(step.key, { records, identities: [], names: [], read, ...(unverified?.length ? { unverified } : {}), ...(undecided.length ? { undecided } : {}) });
      const explanation = emptySelectionExplanation(source, read, found, observedConditions(step, source, read, where), unreadable, gone, callerScoped);
      const checked = where.filter((condition) => condition.same_id !== true || conditionLeaves([condition]).every((leaf) => this.unreturned(read, source[KEYS.records], conditionMembers(leaf)).length > 0));
      const lacking = this.unreturned(read, source[KEYS.records], conditionLeaves(checked).filter((condition) => condition.compare !== compareModes.child_list && !absentOnly(condition)).flatMap(conditionMembers));
      if (lacking.length) throw this.notReturned(source[KEYS.collection], source[KEYS.records], lacking, read.records.length, explanation.missingRest());
      const none = explanation.none();
      const scope = this.run.plan.sets?.find((set) => set.ref === step.key || set.outer === step.key || set.ancestors?.includes(step.key));
      const independent = (this.run.plan.sets?.length ?? 0) > 1 && read.complete && kinComplete(read) && !unverified?.length && undecided.length === 0;
      if (!independent && executionGoals(this.run).some((goal) => goal.effect === effects.write && (!scope || goal.repeat === scope.ref))) throw new RunStop(stops.empty_set, none + unverifiedSay(unverified ?? []), undefined, undefined, unverified?.length ? { unverified: [...unverified] } : undefined);
      this.run.notes.push(none);
      return { records, identities: [], names: [], read, ...(unverified?.length ? { unverified } : {}), ...(undecided.length ? { undecided } : {}) };
    }
    const identities = records.map((record) => sentIdentity(source, (member) => this.inputs.bound(record, source[KEYS.records], member, step.key)) ?? null);
    const unsendable = sendsDerived(source) ? records.filter((_, index) => identities[index] === null) : [];
    if (unsendable.length) throw new RunStop(stops.identity_unsendable, interleave(texts.identity_unsendable_set, [listLabel(source), unsendable.map((record) => recordName(record, source)).join(texts.list_separator)]));
    const left = undecidedExplanation(undecided.length) + unverifiedSay(unverified ?? []);
    if (left.length && !executionGoals(this.run).some((goal) => goal.effect === effects.write)) this.run.notes.push(left.trim());
    return {
      records, identities,
      names: records.map((record) => recordName(record, source, selectedBy)), read, ...(unverified?.length ? { unverified } : {}), ...(excluded === undefined ? {} : { excluded }), ...(undecided.length ? { undecided } : {}),
      ...(unreadable.length ? { unreadable } : {}), ...(gone.length ? { gone: [...gone] } : {}),
    };
  }

  ownSelections(goals: readonly PlanStep[], items: readonly RunItemView[]): void {
    for (const { goal, own } of goals.flatMap((step) => (step.own ?? []).map((entry) => ({ goal: step, own: entry })))) {
      const gathered = this.run.ownReads.get(own.key);
      if (gathered === undefined) continue;
      const due = items.filter((item) => appliesToItem(goal, item) && item.withheld === undefined && runsOnce(this.run, goal.key) === (item === this.run.once));
      const every = due.every((item) => gathered.has(item.index));
      const reads = [...gathered.values()];
      const all: ListRead = { ...unitedRead(reads.map((entry) => entry.read)), ...(due.length > 1 ? { parents: reads.flatMap((entry) => entry.read.records.map(() => entry.parent)) } : {}) };
      const excluded = reads.flatMap((entry) => entry.excluded ?? []);
      const found: Matching = { records: reads.flatMap((entry) => entry.records), where: own.where.filter((condition) => condition.compare !== compareModes.child_list), undecided: reads.flatMap((entry) => entry.undecided), ...(excluded.length ? { excluded } : {}) };
      if (!every && found.records.length === 0) continue;
      try { this.state.remember(own.key, this.selection({ ...goal, key: own.key }, own.source, all, found, false)); }
      catch (error) {
        if (!(error instanceof RunStop) || every) throw error;
      }
    }
  }

  holds(goal: PlanStep): boolean {
    return this.run.plan.steps.some((step) => step.held === goal.key);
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
    this.state.remember(child, relateSelections(relation, selected, parents, (ref) => sourceRef(this.run, ref)));
    this.relatedEdges.add(edge);
  }
}
