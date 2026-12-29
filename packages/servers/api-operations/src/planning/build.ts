import type { StepContext } from "./step-context.js";
import { KEYS, sourcesConfig } from "@spotultra/server-core";
import { effects } from "./codes.js";
import { planningConfig } from "./config.js";
import { openQuestions, opensUnder, refusedAnswers, standing } from "./refused-answers.js";
import type { FormRow } from "./reply-tables.js";
import { formInvalid, refuse } from "./request.js";
import { PlanRefusal, type Plan, type PlanningCorpus, type PlanRequest, type Question } from "./types.js";
import { PlanCatalog } from "./build-catalog.js";
import { PlanForms } from "./build-forms.js";
import { PlanAnswers } from "./build-answers.js";
import { PlanConditions } from "./build-conditions.js";
import { PlanGraph } from "./build-graph.js";
import { PlanSets } from "./build-sets.js";
import { PlanInputPlanner } from "./build-inputs.js";
import { PlanResultBuilder } from "./build-result.js";
import { PlanInputRegistry, PlanFeedback } from "./build-state.js";
import { checkDefinitionFormats } from "./definition-formats.js";
import { checkDefinitionNames } from "./definition-names.js";
import { checkMisplacedInputs } from "./misplaced-inputs.js";
import { ownPlaces } from "./own-lists.js";
import { listedQuestion, returnedQuestion } from "./question-shape.js";
import { tokenBound } from "./references.js";
import { questionsView, validRefsView } from "./view.js";
import { checkRefusedValues } from "./refused-values.js";
import { rehearsePlan } from "./rehearsal.js";
import { runParameterForms } from "./run-parameters.js";

const { errors, refs } = planningConfig;

class Planner {
  private readonly registry = new PlanInputRegistry();
  private readonly feedback = new PlanFeedback(this.registry);
  private readonly catalog: PlanCatalog;
  private readonly forms: PlanForms;
  private readonly answers: PlanAnswers;
  private readonly graph: PlanGraph;
  private readonly sets: PlanSets;
  private readonly compiler: PlanConditions;
  private readonly inputPlanner: PlanInputPlanner;
  private readonly output: PlanResultBuilder;

  constructor(private readonly corpus: PlanningCorpus, private readonly request: PlanRequest) {
    this.feedback.refuse(...request.refused);
    this.catalog = new PlanCatalog(corpus);
    this.forms = new PlanForms(corpus, this.catalog, request);
    this.answers = new PlanAnswers(request, this.forms, this.feedback, this.catalog);
    this.graph = new PlanGraph(corpus, request, this.catalog, this.registry, this.answers, this.feedback);
    this.sets = new PlanSets(this.graph, this.registry, this.answers, this.forms, this.feedback);
    this.compiler = new PlanConditions(corpus, this.catalog, this.forms, this.answers, this.feedback, this.graph);
    this.inputPlanner = new PlanInputPlanner(corpus, this.registry, this.graph, this.sets, this.catalog, this.forms, this.answers, this.feedback, this.compiler);
    this.output = new PlanResultBuilder(corpus, request, this.registry, this.graph, this.sets, this.catalog, this.forms, this.answers, this.feedback, this.compiler, this.inputPlanner);
  }

  async build(): Promise<Plan> {
    const layer = this.corpus.layer;
    if (layer.status === sourcesConfig.statuses.unavailable) throw new PlanRefusal(layer.code ?? errors.goal_operation_unplannable.code, layer.reason ?? "");
    const kin = this.corpus.kin;
    if (kin.status === sourcesConfig.statuses.unavailable) throw new PlanRefusal(kin.code ?? errors.goal_operation_unplannable.code, kin.reason ?? "");
    const goal = this.request.goal;
    const contexts: StepContext[] = [];
    for (const [index, id] of goal.operations.entries()) {
      const operation = this.corpus.operation(id);
      if (operation === undefined) refuse(errors.goal_operation_unknown, [id]);
      const found = await this.catalog.loaded(id, true);
      if (typeof found === "string") refuse(errors.goal_operation_unplannable, [id, found]);
      const key = refs.goal_prefix + String(index + 1);
      contexts.push({ key, operation: found.operation, loaded: found.loaded, form: found.form, goalIndex: index, bound: new Map(), depth: 0 });
    }
    this.graph.setContexts(contexts);
    let previous: string | undefined;
    for (const context of contexts) {
      this.graph.addGoal(context, previous);
      previous = context.key;
      const own = context.operation.effect === effects.read ? ownPlaces(context.key, context.loaded.document[KEYS.lists] ?? []) : [];
      for (const place of own) await this.graph.attachKin(context.operation.id, place.list[KEYS.records]);
      await this.inputPlanner.members(context);
      for (const place of own) if (own.length > 1 || place.list[KEYS.conditions].length > 0) await this.feedback.attempt(() => this.inputPlanner.ownList(context, place));
    }
    while (this.graph.hasDeferred()) {
      const task = this.graph.takeDeferred();
      if (task.serves !== undefined) this.answers.inherit(task.serves, task.ref);
      const token = tokenBound(this.registry.byRef.get(task.serves ?? task.ref)?.binding, task.ref);
      await this.feedback.attempt(async () => {
        const context = await this.graph.supplier(task, this.compiler.conditionMatches, token);
        if (context !== undefined) await (token ? this.inputPlanner.boundMembers(context) : this.inputPlanner.members(context));
      });
    }
    await this.inputPlanner.finishBeforeSets();
    await this.feedback.attempt(() => { this.sets.finishSet(); });
    this.sets.fillSingleRecords();
    await this.inputPlanner.finishAfterSets();
    for (const context of contexts) for (const check of [checkDefinitionFormats, checkDefinitionNames]) await this.feedback.attempt(() => check(this.corpus, this.registry, context));
    for (const pending of this.inputPlanner.personQuestions) this.feedback.ask(this.forms.withRecordForm(pending.question, this.sets.groupOf(pending.step)));
    for (const context of contexts) await checkRefusedValues(this.registry, this.feedback, context);
    for (const context of contexts) this.inputPlanner.withdraw(await checkMisplacedInputs(this.registry, this.feedback, Object.keys(this.request.answers), context));
    for (const [index, question] of this.feedback.questions.entries()) this.feedback.replaceAt(index, this.withOffers(this.answers.writtenListQuestion(question)));
    const unused = this.answers.unused;
    const unknown = Object.keys(this.request.answers).filter((key) => !this.answers.wasUsed(key) && !unused.includes(key) && !opensUnder(key, this.feedback.refused));
    for (const key of unknown) await this.feedback.attempt(() => formInvalid(key, errors.reasons.ref_unknown));
    if (this.feedback.refused.length && !unknown.length) this.refuse([]);
    const plan = this.output.result(unused, await this.catalog.definitions(this.answers.writtenLists), runParameterForms(this.registry, contexts), new Map(contexts.map((context) => [context.key, context.form])), Object.fromEntries(contexts.flatMap(({ key, operation: { note } }) => note === undefined ? [] : [[key, note]])));
    if (unknown.length) this.refuse(this.forms.refRows(this.registry.inputs.filter((input) => !this.inputPlanner.closed(input)), this.inputPlanner.proposals, this.inputPlanner.readConditions, this.inputPlanner.answeredReads), plan);
    await rehearsePlan(this.corpus, plan, this.feedback);
    if (this.feedback.refused.length) this.refuse([]);
    return plan;
  }

  private withOffers(question: Question): Question {
    const offers = this.inputPlanner.offers.get(question.ref);
    return offers === undefined ? listedQuestion(question, this.inputPlanner.listedBefore(question.ref)) : returnedQuestion(question, offers);
  }

  private refuse(others: readonly FormRow[], plan?: Plan): never {
    const refused = standing(this.feedback.refused);
    const open = openQuestions(this.feedback.questions, refused).map((question) => this.answers.credentials.questionWithSecretNotice(question));
    throw refusedAnswers(refused, plan === undefined ? questionsView(open) : validRefsView(plan, open, others));
  }
}

export function buildPlan(corpus: PlanningCorpus, request: PlanRequest): Promise<Plan> {
  return new Planner(corpus, request).build();
}
