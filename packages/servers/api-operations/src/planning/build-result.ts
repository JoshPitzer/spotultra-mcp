import { matchNames, recordMembersFor } from "./identity-inputs.js";
import { KEYS, canonicalJson, deprecationView, digestHex, interleave, isArrayMember, isIdentitySource, isLoaded, isUnder, shortMember, type IdentitySource } from "@spotultra/server-core";
import { bindings, roles, states, valueKinds } from "./codes.js";
import { planningConfig } from "./config.js";
import type { Plan, PlanInput, PlannedDefinition, PlanningCorpus, PlanSet, PlanRequest, WrittenList } from "./types.js";
import { namesOf } from "./words.js";
import { expandedRows } from "./catalog.js";
import type { PlanCatalog } from "./build-catalog.js";
import type { PlanForms } from "./build-forms.js";
import type { PlanAnswers } from "./build-answers.js";
import type { PlanConditions } from "./build-conditions.js";
import type { PlanGraph } from "./build-graph.js";
import type { PlanSets } from "./build-sets.js";
import type { PlanInputPlanner } from "./build-inputs.js";
import { PlanInputRegistry, PlanFeedback } from "./build-state.js";
import { readPrerequisites, goalsBefore } from "./graph-queries.js";
import { namedForm, omittedInputs, refusedInputs } from "./unanswered-inputs.js";
import { ref } from "./references.js";
import { choiceOptional, groupRefs } from "./question-shape.js";
import { shownUnopened } from "./view.js";

const { answers: names, texts } = planningConfig;

export class PlanResultBuilder {

  constructor(private readonly corpus: Pick<PlanningCorpus, "layer" | "valueSource">, private readonly request: Pick<PlanRequest, "answers" | "expand" | "goal">, private readonly registry: Pick<PlanInputRegistry, "byRef" | "inputs">, private readonly graph: Pick<PlanGraph, "followUps" | "goalSteps" | "ordered" | "steps" | "withoutContent">, private readonly sets: Pick<PlanSets, "collections" | "duringRun" | "groups" | "holdsList" | "identitySources" | "once" | "relations" | "selected" | "throughSet" | "unplaceable">, private readonly catalog: Pick<PlanCatalog, "listOf" | "operations">, private readonly forms: Pick<PlanForms, "childRows" | "referencedLists" | "shownLists">, private readonly answers: Pick<PlanAnswers, "credentials" | "given" | "unopened" | "writtenListOf" | "writtenLists">, private readonly feedback: Pick<PlanFeedback, "block" | "blocked" | "questions">, private readonly compiler: Pick<PlanConditions, "conditionMatches">, private readonly inputPlanner: Pick<PlanInputPlanner, "exclusive" | "fixedOptions" | "offers" | "proposals" | "readConditions" | "closed">) {}

  private fromRecord(key: string, source: IdentitySource): { readonly from_record?: readonly { readonly set: string; readonly members: readonly string[] }[] } {
    const open: readonly string[] = [states.unresolved, states.left_out, states.not_chosen, states.awaiting_choice];
    const found = this.graph.goalSteps.flatMap((step) => {
      const loaded = this.corpus.valueSource(this.graph.steps.get(step)!.operation);
      return (isLoaded(loaded) ? loaded.document[KEYS.members] : []).flatMap((member) => {
        const anchorSource = member[KEYS.source];
        const anchorRef = ref(step, member[KEYS.member]);
        if (anchorRef === key || member[KEYS.kind] !== valueKinds.identity || !isIdentitySource(anchorSource) || member[KEYS.many] !== undefined || isArrayMember(member[KEYS.member])) return [];
        const anchor = this.registry.byRef.get(anchorRef);
        if (anchor !== undefined && anchor.binding?.kind !== bindings.select && (!open.includes(anchor.state) || this.inputPlanner.closed(anchor))) return [];
        const members = recordMembersFor(anchorSource, this.catalog.listOf(anchorSource), source).map((entry) => shortMember(anchorSource[KEYS.records], entry));
        return members.length ? [{ set: anchorRef, members }] : [];
      });
    });
    return found.length ? { from_record: found } : {};
  }

  private closedList(list: WrittenList): boolean {
    const under = this.registry.inputs.filter((input) => isUnder(input.ref, list.ref));
    return under.length > 0 && under.every((input) => this.inputPlanner.closed(input));
  }

  result(unused: readonly string[], definitions: readonly PlannedDefinition[], byJob: Plan["by_job"]): Plan {
    const goals = new Set(this.graph.goalSteps);
    const steps = this.graph.ordered(this.compiler.conditionMatches);
    this.sets.unplaceable(goals);
    const sets: PlanSet[] = this.sets.groups.map((chain) => {
      const leaf = chain.at(-1)!;
      const ancestors = chain.slice(0, -1).map((set) => set.ref);
      const outer = ancestors.at(-1);
      const relations = chain.flatMap((set) => this.sets.relations.get(set.ref) ?? []);
      const collections = this.sets.collections.get(leaf.ref);
      const sources = Object.fromEntries([...chain.slice(0, -1), ...this.sets.selected.filter((set) => collections?.includes(set.ref))].flatMap((set) => set.source_ref ? [[set.ref, set.source_ref]] : []));
      const selectors = new Set([...chain.map((set) => set.source_ref ?? set.ref), ...(collections ?? [])]);
      const after = [...new Set([...selectors].flatMap((key) => goalsBefore(steps, key)))];
      const consumer = this.graph.goalSteps.findIndex((key) => this.graph.steps.get(key)?.repeat === leaf.ref);
      if (after.some((key) => this.graph.goalSteps.indexOf(key) >= consumer)) this.feedback.block(leaf.ref, states.set, texts.selection_dependency_cycle);
      return {
        ref: leaf.ref, step: leaf.step, fills: leaf.fills,
        ...(outer ? { outer } : {}), ...(ancestors.length > 1 ? { ancestors } : {}),
        ...(after.length ? { after } : {}), ...(collections ? { collections } : {}),
        ...(Object.keys(sources).length ? { sources } : {}), ...(leaf.source_ref ? { source_ref: leaf.source_ref } : {}),
        ...(relations.length ? { relations } : {}),
      };
    });
    const stagedReads = readPrerequisites(steps, sets.flatMap((set) => {
      if (!set.after?.length) return [];
      const ancestors = set.ancestors ?? (set.outer ? [set.outer] : []);
      return [set.source_ref ?? set.ref, ...ancestors, ...(set.collections ?? [])].map((key) => set.sources?.[key] ?? key);
    }));
    for (const step of steps) {
      if (goals.has(step.key)) continue;
      const waited = goalsBefore(steps, step.key);
      if (waited.length && !stagedReads.has(step.key) && !this.sets.duringRun(step, waited, goals)) this.feedback.block(step.key, step.role, interleave(texts.blocked_lookup_after_write, [step.serves ?? step.key]));
      else if (step.role === roles.lookup && step.repeat === undefined && this.registry.inputs.some((input) => input.step === step.key && this.sets.throughSet(input))) {
        const served = step.serves ?? step.key;
        const owner = this.registry.byRef.get(served)?.step;
        this.feedback.block(step.key, step.role, interleave(texts.blocked_lookup_under_set, [served, owner ? this.graph.steps.get(owner)?.repeat ?? "" : ""]));
      }
    }
    const operations = [...this.catalog.operations.values()].sort((left, right) => left.id.localeCompare(right.id));
    const rules = this.corpus.layer.rules_sha256 ?? "";
    const plan_sha256 = digestHex(canonicalJson({ goal: this.request.goal, answers: this.request.answers, operations, rules }));
    const operationOf = (step: string): string | undefined => this.graph.steps.get(step)?.operation;
    const leftOut = this.registry.inputs.filter((input) => input.state === states.left_out && goals.has(input.step) && !this.inputPlanner.closed(input));
    const optional = leftOut.flatMap((input) => {
      const source = this.sets.identitySources.get(input.ref);
      const fixed = this.inputPlanner.fixedOptions.get(input.ref);
      const offers = this.inputPlanner.offers.get(input.ref);
      const listed = this.answers.writtenListOf(input.ref) !== undefined;
      const entry = this.answers.credentials.withSecretNotice({ ref: input.ref, kind: input.kind, ...(listed ? {} : namedForm(this.corpus, operationOf, input)), ...(input.deprecated === undefined ? {} : { deprecated: deprecationView(input.deprecated) }), ...(source === undefined ? {} : { match: matchNames(source), ...(input.kind === valueKinds.identity ? { id: shortMember(source[KEYS.records], source[KEYS.identity]), ...this.fromRecord(input.ref, source) } : {}) }), ...(offers === undefined ? {} : { [names.modes.returned]: offers.map(({ step, member }) => ({ [names.returned.step]: step, [names.returned.member]: member })) }), ...(fixed === undefined ? {} : { ...fixed.view, ...(fixed.meanings === undefined ? {} : { meanings: namesOf(fixed.meanings) }), ...(fixed.instruction === undefined ? {} : { instruction: fixed.instruction }) }) });
      const { ref: _ref, kind: _kind, ...facts } = entry;
      return listed && Object.keys(facts).length === 0 ? [] : [entry];
    });
    const proposed = this.inputPlanner.proposals.filter((entry) => {
      const binding = this.registry.byRef.get(entry.ref)?.binding;
      return binding?.kind === bindings.hand_over || binding?.kind === bindings.set && this.graph.steps.get(binding.step)?.held === entry.step;
    });
    const lists = this.forms.referencedLists(this.feedback.questions, this.inputPlanner.readConditions);
    const expand = this.request.expand;
    const unopened = this.answers.unopened.filter((choice) => goals.has(choice.step));
    const unlisted = (input: PlanInput): boolean => input.state === states.left_out ? !this.inputPlanner.fixedOptions.has(input.ref) : input.state === states.unresolved && input.kind !== valueKinds.fixed_values;
    const refused = refusedInputs(this.corpus, operationOf, this.registry.inputs.filter((input) => goals.has(input.step) && unlisted(input)));
    const omitted = [
      ...leftOut,
      ...shownUnopened({ unopened, questions: this.feedback.questions }).flatMap((choice) => choice.members.map((member) => ({ step: choice.step, member }))),
      ...this.feedback.questions.flatMap(choiceOptional),
    ].filter((input) => !Object.hasOwn(this.answers.given, ref(input.step, input.member)) && !Object.hasOwn(refused, ref(input.step, input.member)));
    return Object.freeze({
      proposed: Object.freeze(proposed), optional: Object.freeze(optional), unopened: Object.freeze(unopened.map((choice) => this.answers.credentials.withSecretNotice(choice))),
      if_omitted: omittedInputs(this.corpus, operationOf, omitted), refused, by_job: byJob, exclusive: Object.freeze([...this.inputPlanner.exclusive]), lists: Object.freeze(lists), shown_lists: Object.freeze(this.forms.shownLists(lists, this.inputPlanner.readConditions, expand)),
      ...(expand === undefined ? {} : { expanded: Object.freeze(expandedRows(lists, this.forms.childRows, expand)) }), read_conditions: Object.freeze([...this.inputPlanner.readConditions]), written_lists: Object.freeze(this.answers.writtenLists.filter((list) => !this.closedList(list)).map((entry) => this.answers.credentials.withSecretNotice(entry))), definitions: Object.freeze([...definitions]), without_content: Object.freeze(this.graph.withoutContent().filter((key) => !this.feedback.questions.some((question) => groupRefs(question).includes(key)))),
      goal: this.request.goal, answers: this.request.answers, steps, inputs: Object.freeze([...this.registry.inputs]), questions: Object.freeze(this.feedback.questions.map((question) => this.answers.credentials.questionWithSecretNotice(question))), blocked: Object.freeze(this.feedback.blocked.map((entry) => this.answers.credentials.withSecretNotice(entry))),
      secret_inputs: Object.freeze(this.answers.credentials.secretInputsForPlan()),
      ...(sets.length ? { set: { ...sets[0]!, ...(this.sets.once.length ? { once: this.sets.once } : {}) } } : {}),
      ...(sets.length > 1 ? { sets } : {}),
      follow_ups: this.graph.followUps(),
      ...(unused.length ? { unused: Object.freeze([...unused]) } : {}),
      operations, rules_sha256: rules, runnable: this.feedback.questions.length === 0 && this.feedback.blocked.length === 0, plan_sha256,
    });
  }
}
