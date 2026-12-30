import { planningConfig } from "../../dist/src/planning/config.js";
import { bindings, states } from "../../dist/src/planning/codes.js";
import { buildPlan, parsePlanRequest, planView } from "../../dist/src/planning/index.js";

const { separator, choice_marker: choiceMarker, branch_placeholder: placeholder } = planningConfig.refs;

export function planOf(runtime, request) {
  return buildPlan(runtime.planning, parsePlanRequest(request));
}

export async function plannedReply(runtime, request) {
  const internal = await planOf(runtime, request);
  return { internal, reply: planView(internal) };
}

export function rowsOf(table, key = table?.columns?.[0]) {
  if (table === undefined || table === null) return [];
  const { columns, rows, ...rare } = table;
  return rows.map((row) => {
    const entry = Object.fromEntries(columns.map((column, index) => [column, row[index]]));
    const extra = Object.fromEntries(Object.entries(rare).filter(([, values]) => values !== null && typeof values === "object" && !Array.isArray(values) && Object.hasOwn(values, String(entry[key]))).map(([field, values]) => [field, values[String(entry[key])]]));
    return { ...entry, ...extra };
  });
}

function goalOf(ref) {
  return ref.slice(0, ref.indexOf(separator) + separator.length);
}

function branchRefs(reply) {
  const found = [];
  for (const row of [...rowsOf(reply.questions), ...rowsOf(reply.optional), ...rowsOf(reply.valid_refs)]) {
    const form = row.form === null || row.form === undefined ? undefined : reply.forms?.[row.form];
    const branch = form?.branch;
    if (branch === undefined || branch.columns === undefined || !branch.columns.includes("members")) continue;
    for (const entry of rowsOf(branch)) {
      const under = (branch.under ?? "").split(placeholder).join(String(entry.branch));
      for (const member of entry.members) found.push({ ref: goalOf(row.ref) + under + member, branch: entry.branch, form: entry.forms?.[member], optional: (entry.optional ?? []).includes(member), choice: row.ref });
    }
  }
  return found;
}

export function formKeyOf(reply, ref) {
  for (const row of [...rowsOf(reply.questions), ...rowsOf(reply.optional), ...rowsOf(reply.valid_refs)]) if (row.ref === ref) return row.form ?? undefined;
  return branchRefs(reply).find((entry) => entry.ref === ref)?.form;
}

export function formOf(reply, ref) {
  const key = formKeyOf(reply, ref);
  return key === undefined ? undefined : reply.forms[key];
}

export function branchMembersOf(reply, choice, branch) {
  return branchRefs(reply).filter((entry) => entry.choice === choice && (branch === undefined || entry.branch === branch));
}

export function questionsOf(reply) {
  return rowsOf(reply.questions).map((row) => ({ ...row, key: row.form, form: row.form === null ? null : reply.forms[row.form] }));
}

export function questionOf(reply, ref) {
  return questionsOf(reply).find((question) => question.ref === ref);
}

export function optionalOf(reply) {
  return rowsOf(reply.optional).map((row) => ({ ...row, key: row.form, form: reply.forms[row.form] }));
}

export function valuesOf(reply, key) {
  return key === undefined ? undefined : reply.values?.[key];
}

export function narrowValues(reply, form, member) {
  return valuesOf(reply, form?.narrow_by?.[member]);
}

export function stepEntries(plan) {
  return plan.steps.map((step) => ({
    step: step.key, operation: step.operation, name: step.name, effect: step.effect,
    ...(step.source === undefined ? {} : { list: step.source.collection, scope: step.source.scope, paging: step.source.paging?.by }),
    role: step.role,
    ...(step.repeat === undefined ? {} : { repeat: step.repeat }),
    ...(step.own?.some((entry) => entry.where.length) ? { where: step.own.flatMap((entry) => entry.where) } : {}),
    ...(step.held === undefined ? {} : { held: step.held }),
    ...(step.if_unlisted === undefined ? {} : { if_unlisted: { reads: step.if_unlisted.map((probe) => ({ operation: probe.operation, kind: probe.kind, input: probe.input })) } }),
    ...(step.after.length ? { after: [...step.after] } : {}),
  }));
}

function askedInChoice(plan, input) {
  const prefix = goalOf(input.ref) + choiceMarker;
  return input.state === states.awaiting_choice && plan.questions.some((question) => question.ref.startsWith(prefix) && (question.answer_forms.branch ?? []).some((branch) => (branch.members ?? []).includes(input.member)));
}

export function inputEntries(plan) {
  const optional = new Set(plan.optional.map((entry) => entry.ref));
  return plan.inputs.filter((input) => input.binding?.kind !== bindings.same_record && input.state !== states.not_chosen && !optional.has(input.ref) && !askedInChoice(plan, input)).map((input) => ({
    ref: input.ref, kind: input.kind, required: input.required, state: input.state,
    ...(input.deprecated === undefined ? {} : { deprecated: input.deprecated }),
    ...(input.binding === undefined ? {} : { binding: input.binding }),
  }));
}

export function optionalEntries(plan) {
  const asked = new Set(plan.questions.map((question) => question.ref));
  const unopened = plan.unopened.filter((choice) => choice.selected_by === undefined || !asked.has(`${choice.step}${separator}${choice.selected_by}`)).map(({ step: _step, ...choice }) => ({ ...choice, kind: "choice" }));
  return [...plan.optional, ...unopened];
}

export function inputOf(plan, ref) {
  return plan.inputs.find((entry) => entry.ref === ref);
}

export function writtenListEntries(plan) {
  return plan.written_lists;
}
