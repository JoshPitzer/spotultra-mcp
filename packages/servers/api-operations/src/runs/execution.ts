import { choiceItem, planStep } from "./run-facts.js";
import { selectSpec } from "../planning/identity-inputs.js";
import { RunStop, Cancelled, refuse } from "./run-errors.js";
import { KEYS, catalogConfig, executionConfig, isIdentitySource, type InvocationContext, type Sleep } from "@spotultra/server-core";
import { bindings, type Answer, type Question, type PlanStep } from "../planning/index.js";
import { runsConfig } from "./config.js";
import type { Replayed } from "./replay.js";
import type { RunState } from "./types.js";
import type { RunnerDependencies } from "./runner-types.js";
import { chosen, RunTokens } from "./tokens.js";
import { clearStage, clearFileStage, RunReview } from "./review.js";
import { RunCatalog } from "./execution-catalog.js";
import { RunInputs } from "./execution-inputs.js";
import { RunLists } from "./execution-lists.js";
import { RunSelection } from "./execution-selection.js";
import { RunItems } from "./execution-items.js";
import { RunDispatch } from "./execution-dispatch.js";
import { RunBatches } from "./execution-batches.js";
import { RunTransport } from "./execution-transport.js";
import { executionGoals, executionStagedScopes, executionFileSet, executionSelections, executionInterrupted } from "./execution-facts.js";
import { RunRecovery, type Restored } from "./execution-recovery.js";

const { codes, limits, texts } = runsConfig;
const statuses = codes.statuses;
const tokenKinds = codes.token_kinds;
const effects = catalogConfig.effects;
const signInCodes: readonly string[] = [executionConfig.codes.delegated_identity_unavailable];
const pausing: readonly string[] = [limits.paused_reason, ...signInCodes];

export { type Restored } from "./execution-recovery.js";

export class Execution {
  private readonly tokens: RunTokens;
  private readonly review: RunReview;
  private readonly catalog: RunCatalog;
  private readonly inputs: RunInputs;
  private readonly selection: RunSelection;
  private readonly batches: RunBatches;
  private readonly recovery: RunRecovery;
  private readonly dispatch: RunDispatch;
  private readonly items: RunItems;

  constructor(private readonly deps: RunnerDependencies, private readonly run: RunState, context: InvocationContext, private readonly signal: AbortSignal, now: () => number, sleep: Sleep) {
    this.tokens = new RunTokens(deps, run);
    this.catalog = new RunCatalog(deps, run);
    this.inputs = new RunInputs(deps, run, this.catalog, this.tokens);
    this.review = new RunReview(run, now, (ref, item) => this.inputs.anchorRecords(ref, item)?.records ?? []);
    const transport = new RunTransport(deps, run, context, signal);
    const lists = new RunLists(deps, run, signal, this.catalog, transport);
    this.selection = new RunSelection(deps, run, signal, this.catalog, this.inputs, lists, transport, this.tokens);
    const items = new RunItems(deps, run, signal, this.catalog, this.inputs, this.selection);
    this.dispatch = new RunDispatch(deps, run, context, signal, now, sleep, this.catalog, this.inputs, lists, this.selection, transport, this.tokens, this.review);
    this.batches = new RunBatches(deps, run, signal, items, this.selection, this.dispatch, this.review);
    this.recovery = new RunRecovery(deps, run, signal, this.selection, items);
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

  async restoreChoices(question: Question): Promise<Question> {
    return this.selection.restoreChoices(question);
  }

  async advance(): Promise<void> {
    this.run.questions = [];
    if (this.run.items === undefined && this.run.nestedSelection === undefined && this.run.childMatches === undefined) { this.run.childReads.clear(); this.run.gone.length = 0; this.run.goneParents = new WeakMap(); this.run.unreadable.length = 0; }
    delete this.run.stop;
    await this.prepare();
    try {
      await this.selection.resolve();
      const named = executionFileSet(this.run);
      if (named !== undefined) { await this.batches.walkFiles(named); return; }
      if (executionStagedScopes(this.run)) {
        this.run.items ??= [];
        await this.batches.walkOrderedRecords(this.run.items);
        return;
      }
      if (this.run.items === undefined) this.run.items = await this.items.buildItems();
      if (executionGoals(this.run).some((goal) => goal.effect === effects.write) && (this.run.plan.set !== undefined || this.run.items.some((item) => item.batch !== undefined))) {
        await this.batches.walkRecords(this.run.items);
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
      const source = input.binding?.kind === bindings.select && input.binding.token !== undefined ? this.catalog.memberDocument(input)?.[KEYS.source] : undefined;
      if (input.binding?.kind !== bindings.select || input.binding.token === undefined || !isIdentitySource(source)) continue;
      const token = this.run.tokens.get(input.binding.token) ?? this.deps.store.resolve(input.binding.token, this.run.owner);
      const list = this.catalog.listEntry(source[KEYS.operation], source[KEYS.records]);
      if (token !== undefined && token.kind === tokenKinds.record) {
        const selection = this.run.recheckTargets && input.binding?.kind === bindings.select ? this.run.selections.get(input.binding.step) : undefined;
        this.run.picked.set(input.ref, { selection: selection ?? chosen(token), source, ...(list === undefined ? {} : { list }) });
      }
    }
    await this.catalog.prepareForms();
  }

  private halted(error: RunStop): void {
    this.run.stop = { reason: error.reason, detail: error.detail, ...(error.facts === undefined ? {} : { facts: error.facts }) };
    if (error.question !== undefined) { this.run.questions = [error.question]; this.run.status = statuses.needs_answer; }
    else this.run.status = pausing.includes(error.reason) ? statuses.paused : statuses.stopped;
    if (this.run.status === statuses.stopped && this.run.fileRun !== undefined) {
      clearFileStage(this.run.fileRun);
      delete this.run.fileRun.inventory;
      this.dispatch.release(texts.not_sent);
    }
    if (this.run.status === statuses.stopped && this.run.recordRun !== undefined) {
      clearStage(this.run.recordRun);
      this.dispatch.release(texts.not_sent);
    }
    if (this.run.status === statuses.stopped) {
      delete this.run.nestedSelection;
      delete this.run.childMatches;
      delete this.run.recordConditions;
      delete this.run.offsetReads;
    }
  }

  async expandChoices(question: Question): Promise<Question> {
    const spec = question.lookup;
    const step = spec === undefined ? undefined : planStep(this.run, spec.step);
    if (step?.source === undefined || spec === undefined) refuse(runsConfig.errors.read_invalid);
    await this.prepare();
    const item = choiceItem(this.run, question);
    const read = (step.repeat !== undefined ? item?.lookups : this.run.lookups)?.get(step.key) ?? await this.selection.lookup(step, step.source, item);
    const matching = await this.selection.recordMatcher(step, step.source, item);
    const expanded = this.selection.matchQuestion(step, step.source, read, matching(read.records, spec), spec, item, undefined, question, true);
    await this.tokens.written();
    if (expanded.question === undefined) refuse(runsConfig.errors.read_invalid);
    return { ...question, facts: { ...question.facts, candidates: expanded.question.facts!.candidates! } };
  }

  async clarify(step: PlanStep, ref: string, answer: Answer): Promise<string | undefined> {
    const source = step.source!;
    const spec = selectSpec(ref, answer, source, () => step.list);
    await this.prepare();
    const item = choiceItem(this.run, this.run.questions.find((question) => question.ref === ref));
    try {
      await this.selection.resolveStep(step, item, spec);
    } catch (error) {
      if (!(error instanceof RunStop) || error.question === undefined) throw error;
      this.halted(error);
      await this.tokens.written();
      return undefined;
    }
    const selection = executionSelections(this.run, step, item).get(step.key);
    executionSelections(this.run, step, item).delete(step.key);
    if (selection?.identities[0] == null) refuse(runsConfig.errors.answers_after_writes);
    const token = this.tokens.issue({ kind: tokenKinds.record, operation: step.operation, value: selection.identities[0], name: selection.names[0]!, record: selection.records[0] });
    await this.tokens.written();
    return token;
  }
}
