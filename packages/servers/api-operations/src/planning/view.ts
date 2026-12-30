import { interleave, requestsConfig, secretInputsNotice, type JsonObject, type JsonValue } from "@spotultra/server-core";
import { bindings } from "./codes.js";
import { planningConfig } from "./config.js";
import type { Plan, PlanInput } from "./types.js";
import { definitionsView } from "./definition-view.js";
import { statedLeaves } from "./element-answers.js";
import { ref } from "./step-context.js";
import { ReplyForms, tableOf, type FormRow } from "./reply-tables.js";
import { choiceMembers } from "./question-shape.js";

const { answers, refs, texts } = planningConfig;
const names = refs.replies;
const view = refs.form_view;
const columns = refs.tables;
const secrets = requestsConfig.secrets.reply;

function statedValue(input: PlanInput): JsonValue | undefined {
  const binding = input.binding;
  if (binding?.kind === bindings.value) return binding.value;
  return binding?.kind === bindings.elements || binding?.kind === bindings.defaulted ? statedLeaves(binding.value, binding.lookups) : undefined;
}

export function uncheckedView(inputs: readonly PlanInput[]): JsonObject {
  const entries = inputs.flatMap((input) => {
    const value = statedValue(input);
    return input.unchecked === undefined || value === undefined ? [] : [{
      [names.ref]: input.ref, [names.value]: value,
      ...(input.unchecked.lists.length ? { [names.lists]: [...input.unchecked.lists] } : {}),
    }];
  });
  return tableOf(names.unchecked, entries, columns.unchecked);
}

function unusedView(plan: Pick<Plan, "unused">): JsonObject {
  return plan.unused?.length ? { [names.unused]: [...plan.unused] } : {};
}

function optionalForm(entry: Plan["optional"][number]): JsonObject {
  const { ref: _ref, match, values, [secrets.secret_input]: _mark, [secrets.secret_inputs]: _notice, ...rest } = entry as Plan["optional"][number] & JsonObject;
  return {
    ...(match === undefined ? {} : { [view.match]: [...match] }),
    ...(values === undefined ? {} : { [view.values]: [...values] }),
    ...(match === undefined && values === undefined ? { [names.value]: true } : {}),
    ...rest,
  };
}

export function shownUnopened(plan: Pick<Plan, "unopened" | "questions">): Plan["unopened"] {
  const asked = new Set(plan.questions.map((question) => question.ref));
  return plan.unopened.filter((choice) => choice.selected_by === undefined || !asked.has(ref(choice.step, choice.selected_by)));
}

function optionalRows(plan: Pick<Plan, "optional" | "unopened" | "questions">): FormRow[] {
  const inputs = plan.optional.map((entry) => ({ ref: entry.ref, form: optionalForm(entry) }));
  const unopened = shownUnopened(plan).map((choice) => ({
    ref: choice.ref,
    form: {
      [answers.modes.branch]: choice.branches.map((branch) => ({ [view.value]: branch })),
      [names.members]: choice.members.map((member) => ref(choice.step, member)),
      ...(choice.selected_by === undefined ? {} : { [names.opened_by]: ref(choice.step, choice.selected_by) }),
    },
  }));
  return [...inputs, ...unopened];
}

export function readAsView(inputs: readonly PlanInput[]): JsonObject {
  const entries = inputs.flatMap((input) => {
    const value = input.shown_as ?? (input.binding?.kind === bindings.value ? input.binding.value : undefined);
    return input.mapped_from === undefined || value === undefined ? [] : [{ [names.ref]: input.ref, [names.value]: value, [names.word]: input.mapped_from }];
  });
  return tableOf(names.read_as, entries, columns.read_as);
}

export function listsView(lists: Readonly<Record<string, JsonObject>>, expanded: Plan["expanded"], forms: ReplyForms): JsonObject {
  const shown = Object.entries(lists).map(([key, list]) => {
    const rows = Array.isArray(list[view.conditions]) ? (list[view.conditions] as JsonObject[]) : [];
    const opened = expanded?.[key];
    return [key, forms.conditions(rows.map((row) => opened?.[String(row[view.member])] ?? row))] as const;
  });
  return shown.length ? { [names.lists]: Object.fromEntries(shown) } : {};
}

function branchRefs(plan: Pick<Plan, "questions">): Set<string> {
  return new Set(plan.questions.flatMap((question) => choiceMembers(question).map((member) => ref(question.ref.slice(0, question.ref.indexOf(refs.separator)), member))));
}

export function validRefsView(plan: Plan, questions: Plan["questions"], others: readonly FormRow[]): JsonObject {
  const forms = new ReplyForms();
  const inBranch = branchRefs(plan);
  const asked = new Set(plan.questions.map((question) => question.ref));
  const rows = [...optionalRows(plan), ...others.filter((row) => !inBranch.has(row.ref))].filter((row) => !asked.has(row.ref));
  const shown = rows.filter((row, index) => rows.findIndex((other) => other.ref === row.ref) === index);
  return { ...forms.questions(questions), ...tableOf(names.valid_refs, forms.rows(shown), columns.optional, refs.table_keys.ref, columns.optional), ...forms.toJson() };
}

export function questionsView(questions: Plan["questions"]): JsonObject {
  const forms = new ReplyForms();
  return { ...forms.questions(questions), ...forms.toJson() };
}

export function operationNotes({ notes }: Pick<Plan, "notes">): readonly string[] {
  return Object.entries(notes).map(([step, note]) => interleave(texts.operation_note, [step, note]));
}

export function planView(plan: Plan): JsonObject {
  const forms = new ReplyForms();
  const questions = forms.questions(plan.questions);
  const optional = forms.optional(optionalRows(plan));
  const lists = listsView(Object.fromEntries(plan.shown_lists.map((key) => [key, plan.lists[key]!])), plan.expanded, forms);
  return {
    [names.runnable]: plan.runnable,
    ...(plan.runnable || plan.blocked.length ? {} : { [names.next]: texts.next_run }),
    ...secretInputsNotice(plan.secret_inputs, requestsConfig.secrets.reply.ref),
    ...questions,
    ...forms.toJson(),
    ...lists,
    ...optional,
    ...(Object.keys(plan.if_omitted).length ? { [names.if_omitted]: { ...plan.if_omitted } } : {}),
    ...(Object.keys(plan.refused).length ? { [names.refused]: { ...plan.refused } } : {}),
    ...(Object.keys(plan.by_job).length ? { [names.by_job]: { ...plan.by_job } } : {}),
    ...(Object.keys(plan.notes).length ? { [names.notes]: [...operationNotes(plan)] } : {}),
    ...(plan.exclusive.length ? { [names.at_most_one]: plan.exclusive.map((keys) => [...keys]) } : {}),
    ...readAsView(plan.inputs),
    ...uncheckedView(plan.inputs),
    ...(plan.without_content.length ? { [names.without_content]: [...plan.without_content] } : {}),
    ...tableOf(names.read_conditions, plan.read_conditions.map((entry) => ({ [names.ref]: entry.ref, [names.list]: entry.conditions_in })), columns.read_conditions),
    ...tableOf(names.written_lists, plan.written_lists.map((entry) => ({ [names.ref]: entry.ref, [names.members]: [...entry.members], ...(entry.optional === undefined ? {} : { [names.optional]: [...entry.optional] }), ...(entry.by_value === undefined ? {} : { [names.by_value]: Object.fromEntries(Object.entries(entry.by_value).map(([member, values]) => [member, Object.fromEntries(Object.entries(values).map(([value, needed]) => [value, [...needed]]))])) }), ...(entry.files === undefined ? {} : { [names.files]: [...entry.files] }), ...(entry.definition === undefined ? {} : { [names.definition]: entry.definition }) })), columns.written_lists),
    ...definitionsView(plan.definitions),
    ...tableOf(names.blocked, plan.blocked.map((entry) => ({ [names.ref]: entry.ref, [names.reason]: entry.detail })), columns.blocked),
    ...unusedView(plan),
  };
}
