import { RunLifecycle } from "./lifecycle.js";
import { RunStateOwner } from "./state.js";
import { choiceItem, runItems, runsOnce, stepSourceKey, listedIn, planStep, poolMembers, readOnly } from "./run-facts.js";
import { bindings, type Answer, type Question, type PlanStep } from "../planning/execution-contract.js";
import { RunStop, Cancelled } from "./run-errors.js";
import { KEYS, catalogConfig, refuse, type InvocationContext, type Sleep } from "@spotultra/server-core";
import { runsConfig } from "./config.js";
import type { Replayed } from "./replay.js";
import type { RunState } from "./types.js";
import type { RunnerDependencies } from "./runner-types.js";
import { chosen, RunTokens } from "./tokens.js";
import { RunReview } from "./review.js";
import { RunCatalog } from "./execution-catalog.js";
import { RunInputs } from "./execution-inputs.js";
import { RunLists } from "./execution-lists.js";
import { RunSelection } from "./execution-selection.js";
import { RunItems } from "./execution-items.js";
import { RunDispatch } from "./execution-dispatch.js";
import { RunBatches } from "./execution-batches.js";
import { RunTransport } from "./execution-transport.js";
import { executionStagedScopes, executionFileSet } from "./execution-facts.js";
import { executionInterrupted } from "./execution-interruption.js";
import { RunRecovery } from "./execution-recovery.js";
import type { Restored } from "./recovery-contracts.js";

const { codes } = runsConfig;
const tokenKinds = codes.token_kinds;
const effects = catalogConfig.effects;

export { type Restored } from "./recovery-contracts.js";

export class Execution {
  private readonly tokens: RunTokens;
  private readonly review: RunReview;
  private readonly catalog: RunCatalog;
  private readonly inputs: RunInputs;
  private readonly selection: RunSelection;
  private readonly batches: RunBatches;
  private readonly recovery: RunRecovery;
  private readonly dispatch: RunDispatch;
  private readonly lists: RunLists;
  private readonly items: RunItems;

  private readonly run: ReturnType<RunStateOwner["execution"]>;
  private readonly lifecycle: RunLifecycle;
  private readonly progress: RunStateOwner["progress"];
  private readonly selectionState: RunStateOwner["selection"];

  constructor(private readonly deps: RunnerDependencies, run: RunState, context: InvocationContext, private readonly signal: AbortSignal, now: () => number, sleep: Sleep) {
    const state = new RunStateOwner(run);
    this.run = state.execution();
    this.progress = state.progress;
    this.lifecycle = new RunLifecycle(run);
    this.selectionState = state.selection;
    this.tokens = new RunTokens(deps, state.tokens);
    this.catalog = new RunCatalog(deps, state.catalog());
    this.inputs = new RunInputs(deps, state.inputs(), state.progress, state.selection, this.catalog, this.tokens);
    this.review = new RunReview(state.review(), this.lifecycle, now, (ref, item) => this.inputs.anchorRecords(ref, item)?.records ?? []);
    const transport = new RunTransport(deps, state.transport(), this.review, context, signal);
    const lists = new RunLists(deps, state.lists(), signal, this.catalog, transport);
    this.lists = lists;
    this.selection = new RunSelection(deps, state.selecting(), state.selection, signal, this.catalog, this.inputs, lists, transport, this.tokens);
    const items = new RunItems(deps, state.items(), state.progress, signal, this.catalog, this.inputs, this.selection);
    this.dispatch = new RunDispatch(deps, state.dispatch(), state.progress, this.lifecycle, context, signal, now, sleep, this.catalog, this.inputs, lists, this.selection, transport, this.tokens, this.review, state.selection);
    this.batches = new RunBatches(deps, state.batches(), state.progress, this.lifecycle, signal, items, this.selection, this.dispatch, this.review);
    this.recovery = new RunRecovery(deps, state.recovery(), state.progress, signal, this.selection, items);
    this.items = items;
  }

  async restore(replayed: Replayed): Promise<Restored> {
    await this.prepare();
    try { await this.recovery.restoreProgress(replayed); }
    catch (error) {
      if (!(error instanceof RunStop)) throw error;
      this.halted(error);
      return { restored: false };
    }
    return this.recovery.result();
  }

  async advance(): Promise<void> {
    this.lifecycle.beginAdvance();
    await this.prepare();
    try {
      await this.selection.resolve();
      const named = executionFileSet(this.run);
      if (named !== undefined) { await this.batches.walkFiles(named); return; }
      if (executionStagedScopes(this.run)) {
        this.progress.ensureItems();
        await this.batches.walkOrderedRecords(this.progress.items()!);
        return;
      }
      if (this.run.items === undefined) this.progress.setItems(await this.items.buildItems());
      if (!readOnly(this.run) && (this.run.plan.set !== undefined || this.run.items!.some((item) => item.batch !== undefined))) {
        await this.batches.walkRecords(this.progress.items()!);
      } else await this.batches.walk();
    } catch (thrown) {
      const error = !(thrown instanceof RunStop) && this.signal.reason instanceof Cancelled ? executionInterrupted(this.signal) : thrown;
      if (!(error instanceof RunStop)) throw error;
      this.halted(error);
      await this.tokens.written();
    }
  }

  private async prepare(): Promise<void> {
    await this.inputs.prepareAllowed();
    this.run.picked.clear();
    for (const input of this.run.plan.inputs) {
      const source = input.binding?.kind === bindings.select && input.binding.token !== undefined ? this.catalog.selectSource(input, input.binding.step) : undefined;
      if (input.binding?.kind !== bindings.select || input.binding.token === undefined || source === undefined) continue;
      const token = this.run.tokens.get(input.binding.token) ?? this.deps.store.resolve(input.binding.token, this.run.owner);
      const list = this.catalog.listEntry(source[KEYS.operation], source[KEYS.records]);
      if (token !== undefined && token.kind === tokenKinds.record) {
        const selection = this.run.recheckTargets ? this.run.selections.get(input.binding.step) : undefined;
        this.run.picked.set(input.ref, { selection: selection ?? chosen(token), source, ...(list === undefined ? {} : { list }) });
      }
    }
    await this.catalog.prepareForms();
  }

  private halted(error: RunStop): void {
    this.lifecycle.halted(error, (note) => this.dispatch.release(note));
  }

  async expandChoices(question: Question): Promise<Question> {
    const spec = question.lookup;
    const step = spec === undefined ? undefined : planStep(this.run, spec.step);
    if (step?.source === undefined || spec === undefined) refuse(runsConfig.errors.read_invalid);
    await this.prepare();
    const item = this.selectionState.item(choiceItem(this.run, question));
    const matching = await this.selection.recordMatcher(step, step.source, item);
    const read = await this.selection.listRead(step, item, true, (records) => matching(records, spec).length > 0);
    const expanded = this.selection.matchQuestion(step, step.source, read, matching(read.records, spec), spec, item, undefined, question, true);
    await this.tokens.written();
    if (expanded.question === undefined) refuse(runsConfig.errors.read_invalid);
    return { ...question, facts: { ...question.facts, candidates: expanded.question.facts!.candidates! } };
  }

  async decide(question: Question, token: string): Promise<void> {
    const goal = planStep(this.run, String(question.facts?.returned_by))!;
    const item = runsOnce(this.run, goal.key) ? this.run.once : choiceItem(this.run, question);
    if (item === undefined) refuse(runsConfig.errors.choice_unknown);
    await this.dispatch.decide(item, goal, question.ref, token);
  }

  readAgain(): void {
    this.forgetLacking((step) => { this.lists.forget(step.operation); });
  }

  matchAgain(): void {
    this.forgetLacking();
  }

  private forgetLacking(also?: (step: PlanStep) => void): void {
    for (const item of runItems(this.run)) {
      for (const step of this.run.plan.steps) {
        if (step.effect !== effects.read || !this.dispatch.lacks(item, step)) continue;
        this.progress.forgetResult(item, step.key);
        also?.(step);
      }
    }
  }

  async clarify(step: PlanStep, ref: string, answer: Answer): Promise<string | undefined> {
    await this.prepare();
    const item = this.selectionState.item(choiceItem(this.run, this.run.questions.find((question) => question.ref === ref)));
    try {
      await this.selection.resolveStep(step, item, answer);
    } catch (error) {
      if (!(error instanceof RunStop) || error.question === undefined) throw error;
      this.halted(error);
      await this.tokens.written();
      return undefined;
    }
    const selection = this.selectionState.take(step.key, step.repeat === undefined ? undefined : item);
    if (selection?.identities[0] == null) refuse(runsConfig.errors.answers_after_writes);
    const listed = listedIn(poolMembers(this.run, step), selection) ?? step;
    const list = stepSourceKey(listed);
    const token = this.tokens.issue({ kind: tokenKinds.record, operation: listed.operation, ...(list === undefined ? {} : { list }), value: selection.identities[0], name: selection.names[0]!, record: selection.records[0] });
    await this.tokens.written();
    return token;
  }
}
