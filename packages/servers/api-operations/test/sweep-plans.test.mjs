import assert from "node:assert/strict";
import test from "node:test";
import { operationHandlers } from "../dist/src/server/operations.js";
import { sharedRuntime } from "./support/corpus.mjs";
import { inputEntries, narrowValues, optionalEntries, planOf, questionsOf, rowsOf } from "./support/plan-groups.mjs";
import { liveOperations, shortMember, valueSourceOf } from "./support/generate.mjs";
import { requestsConfig } from "@spotultra/server-core";

const credentialsConfig = requestsConfig.credentials;
const api = await sharedRuntime();
const where = JSON.parse(await (await import("node:fs/promises")).readFile(new URL("../config/planning/where.json", import.meta.url), "utf8"));
const maxExpand = JSON.parse(await (await import("node:fs/promises")).readFile(new URL("../config/planning/limits.json", import.meta.url), "utf8")).max_expand;
const isChild = (row) => row.compare === "child_list";
const branchForms = (reply, form) => rowsOf(form?.branch?.columns?.includes("forms") ? form.branch : undefined).flatMap((row) => Object.values(row.forms ?? {}).map((key) => reply.forms[key]));
const setsIn = (reply, question) => [question.form, ...branchForms(reply, question.form)].map((form) => form?.set).filter((key) => typeof key === "string");
const resolved = (reply, row) => ({ ...row, ...(typeof row.operators === "string" ? { operators: reply.operators[row.operators] } : {}), ...(typeof row.values === "string" ? { values: reply.values[row.values] } : {}) });
function conditionRows(reply, list) {
  const plain = rowsOf(list.conditions, "member").map((row) => resolved(reply, row));
  const children = rowsOf(list.child_lists, "member").map(({ expanded, ...row }) => expanded === undefined || expanded === null ? { ...row, compare: "child_list" } : { ...row, ...expanded, compare: "child_list", conditions: conditionRows(reply, expanded) });
  return [...plain, ...children];
}
async function fullList(request, reply, key) {
  const members = rowsOf(reply.lists[key].child_lists, "member").map((row) => row.member);
  const expanded = new Map();
  for (let start = 0; start < members.length; start += maxExpand) {
    const chunk = members.slice(start, start + maxExpand);
    const view = await operationHandlers.operation_plan(api, { ...request, expand: chunk.map((child) => ({ list: key, child })) });
    for (const row of conditionRows(view, view.lists[key])) if (chunk.includes(row.member)) expanded.set(row.member, row);
  }
  return { conditions: conditionRows(reply, reply.lists[key]).map((row) => expanded.get(row.member) ?? row) };
}
const fits = (compare, operator) => where.operators[operator]?.compare.includes(compare) === true || compare === "child_list" && [where.syntax.count, where.syntax.latest].includes(operator);

test("every live operation plans with no answers: the plan builds, each set question finds its list, and each condition offers only operators its comparison takes", async () => {
  const seen = { operations: 0, questions: 0, lists: new Set(), conditions: 0, refused: [] };
  for (const id of liveOperations) {
    let plan;
    let bare;
    try { [bare, plan] = await Promise.all([operationHandlers.operation_plan(api, { goal: { operations: [id] }, answers: {} }), operationHandlers.operation_plan(api, { goal: { operations: [id] }, answers: {}, lists: true })]); }
    catch (error) { seen.refused.push(`${id}: ${error.code} ${error.message}`); continue; }
    seen.operations += 1;
    const questions = questionsOf(plan);
    assert.equal(plan.runnable, questions.length === 0 && plan.blocked === undefined, id);
    assert.ok(Object.keys(bare.lists ?? {}).every((key) => rowsOf(bare.read_conditions).some((entry) => entry.list === key)), `${id}: without lists, only read_conditions lists are shown`);
    const internal = await planOf(api, { goal: { operations: [id] }, answers: {} });
    for (const question of internal.questions) assert.ok(typeof question.ask === "string" && question.ask.length > 0 && !question.ask.includes("undefined"), `${id} ${question.ref}: ${question.ask}`);
    for (const question of questions) {
      seen.questions += 1;
      assert.ok(question.ask === undefined || question.ask === null || question.ask.length > 0 && !question.ask.includes("undefined"), `${id} ${question.ref}: ${question.ask}`);
      const set = question.form.set;
      if (typeof set !== "string") continue;
      const list = plan.lists?.[set];
      assert.ok(list !== undefined, `${id} ${question.ref}: set ${set} is not in lists`);
      seen.lists.add(set);
      for (const condition of conditionRows(plan, list)) {
        seen.conditions += 1;
        for (const operator of condition.operators ?? []) assert.ok(fits(condition.compare, operator), `${id} ${set} ${condition.member}: ${operator} on ${condition.compare}`);
        if (isChild(condition)) assert.ok(typeof condition.list === "string" && Number.isInteger(condition.conditions) && condition.operators === undefined, `${id} ${condition.member}: a child list is one row`);
        if (condition.compare === "fixed_values") assert.ok(Array.isArray(condition.values) && condition.values.length > 0, `${id} ${condition.member} has no values`);
      }
    }
    for (const key of Object.keys(plan.lists ?? {})) assert.ok(questions.some((question) => setsIn(plan, question).includes(key)) || rowsOf(plan.read_conditions).some((entry) => entry.list === key), `${id}: lists holds ${key}, which no question refers to`);
  }
  assert.deepEqual(seen.refused, []);
  assert.equal(seen.operations, liveOperations.length);
  assert.ok(seen.lists.size >= 100, String(seen.lists.size));
});

test("every input or wrapper a request cannot be sent without is either given, asked for, or named in a question that lists the inputs able to fill it, for every operation", async () => {
  const under = (member, address) => member === address || address.endsWith(":") && member.startsWith(address) || member.startsWith(`${address}.`) || member.startsWith(`${address}[]`);
  let groups = 0;
  let asked = 0;
  for (const id of liveOperations) {
    const form = await api.planning.form(id);
    const plan = await planOf(api, { goal: { operations: [id] }, answers: {} });
    for (const group of form.required_groups.filter((entry) => entry.always && !entry.address.includes("[]"))) {
      groups += 1;
      const inputs = inputEntries(plan).filter((input) => input.ref.startsWith("g1/") && !input.ref.slice(3).includes("/") && (under(input.ref.slice(3), group.address) || under(group.address, input.ref.slice(3))));
      const copies = plan.inputs.filter((input) => input.binding?.kind === "same_record").map((input) => input.ref).some((ref) => under(ref.slice(3), group.address) || under(group.address, ref.slice(3)));
      const chosen = plan.questions.some((entry) => entry.kind === "choice" && entry.ref.startsWith("g1/choice:") && (entry.answer_forms.branch ?? []).some((branch) => (branch.members ?? []).some((member) => under(member, group.address) || under(group.address, member))));
      const settled = copies || chosen || inputs.some((input) => input.state !== "left_out" && input.state !== "not_chosen");
      const question = plan.questions.find((entry) => entry.ref === `g1/required:${group.address}`);
      const blocked = plan.blocked.some((entry) => entry.ref === `g1/required:${group.address}`);
      assert.ok(settled || question !== undefined || blocked, `${id}: nothing gives, asks for or names ${group.address}`);
      const alone = plan.questions.filter((entry) => valueSourceOf(id).members.some((member) => !member.required && entry.ref === `g1/${member.member}` && under(member.member, group.address)));
      asked += question === undefined ? alone.length : 1;
      if (question === undefined) continue;
      assert.ok(question.answer_forms.one_of.length > 1, `${id} ${group.address}`);
      assert.ok(question.answer_forms.one_of.every((ref) => optionalEntries(plan).some((entry) => entry.ref === ref) || inputEntries(plan).some((input) => input.ref === ref)), `${id} ${group.address}`);
      assert.equal(plan.runnable, false, id);
    }
  }
  assert.ok(groups > 1500, String(groups));
  assert.ok(asked >= 60, `questions for an input or wrapper nothing was given for: ${asked}`);
});

test("an input the contract requires once an optional body is sent is asked for when another body input is given, and not before", async () => {
  const goal = { operations: ["fabric/525"] };
  const workspace = { "g1/path_parameters:workspaceId": { id: "aaaaaaaa-0000-4000-8000-000000000001" } };
  const required = "g1/body:status";
  const asked = (plan) => rowsOf(plan.questions).some((question) => question.ref === required);
  const form = await api.planning.form("fabric/525");
  assert.ok(form.required_groups.some((group) => group.address === "body:status" && group.always === false));
  assert.equal(asked(await operationHandlers.operation_plan(api, { goal, answers: workspace })), false);
  const sent = { ...workspace, "g1/body:destination.type": { value: "Lakehouse" } };
  const missing = await operationHandlers.operation_plan(api, { goal, answers: sent });
  assert.equal(asked(missing), true);
  assert.equal(missing.runnable, false);
  const given = await operationHandlers.operation_plan(api, { goal, answers: { ...sent, "g1/body:status": { value: "Enabled" } } });
  assert.equal(asked(given), false);
});

test("a plan publishes child predicate schemas on expand and only the condition guidance its lists use", async () => {
  const plans = [];
  for (const id of liveOperations) {
    const request = { goal: { operations: [id] }, answers: {} };
    plans.push({ id, request, plan: await operationHandlers.operation_plan(api, request) });
  }
  let children = 0;
  const expanded = new Set();
  for (const { id, request, plan } of plans) {
    const fresh = Object.keys(plan.lists ?? {}).filter((key) => !expanded.has(key));
    for (const key of fresh) expanded.add(key);
    const lists = await Promise.all(fresh.map((key) => fullList(request, plan, key)));
    const child = lists.flatMap((list) => list.conditions).filter(isChild);
    for (const condition of child) {
      children += 1;
      assert.equal(typeof condition.list, "string", `${id} ${condition.member}`);
      assert.ok(condition.operators.includes(where.syntax.count), `${id} ${condition.member}: count predicate missing`);
      assert.equal(condition.operators.includes(where.syntax.latest), condition.ordering !== undefined, `${id} ${condition.member}: latest requires declared ordering`);
      assert.ok(Array.isArray(condition.conditions), `${id} ${condition.member}: child schema missing`);
      assert.ok(condition.conditions.every((entry) => typeof entry.member === "string" && typeof entry.compare === "string"), `${id} ${condition.member}: invalid child field`);
      assert.ok(condition.count_comparisons.length > 0 && condition.count_comparisons.every((operator) => fits("number", operator)), `${id} ${condition.member}: invalid count comparisons`);
      assert.ok(Array.isArray(condition.distinct_by) && condition.distinct_by.every((member) => typeof member === "string" && member.length > 0 && !member.includes("[]")), `${id} ${condition.member}: distinct fields must be scalar`);
    }
    assert.equal(plan.condition_forms, undefined, id);
    assert.ok(Object.values(plan.lists ?? {}).every((list) => Object.keys(list).every((name) => name === "conditions" || name === "child_lists")), id);
  }
  assert.ok(children > 0);
  const without = plans.find(({ plan }) => plan.questions !== undefined && plan.lists === undefined);
  assert.ok(without !== undefined && without.plan.condition_forms === undefined);
});

test("the file form is offered only for free text the corpus marks as content or as encoded and for an input whose contract takes a file's bytes, and the narrow_by of every input with a record rule shows only the values the rule takes, with no record rule text", async (t) => {
  let offered = 0;
  let refused = 0;
  let rules = 0;
  const bytes = [];
  for (const id of liveOperations) {
    const plan = await operationHandlers.operation_plan(api, { goal: { operations: [id] }, answers: {} });
    const kinds = new Map((await planOf(api, { goal: { operations: [id] }, answers: {} })).questions.map((question) => [question.ref, question.kind]));
    const form = await api.planning.form(id);
    for (const question of questionsOf(plan)) {
      const member = question.ref.slice(3);
      const declared_ = valueSourceOf(id);
      const under = (entry, name) => name === entry.input || name.startsWith(`${entry.input}.`) || name.startsWith(`${entry.input}[`);
      const marked = declared_.members.find((entry) => entry.member === member)?.encoded !== undefined || (declared_.content ?? []).some((entry) => under(entry, member) && !declared_.members.some((other) => other.encoded !== undefined && under(entry, other.member)));
      if (question.form.file !== undefined) { offered += 1; if (form.fileBytes(member)) bytes.push(`${id} ${member}`); assert.ok(member.startsWith("body:") && (form.fileBytes(member) || form.longText(member) && marked), `${id} ${member}`); }
      else if (kinds.get(question.ref) === "person" && member.startsWith("body:") && !marked) refused += 1;
      const declared = valueSourceOf(id).members.find((entry) => entry.member === member)?.records;
      if (declared !== undefined) {
        rules += 1;
        assert.equal(question.form.records_not_taken, undefined, `${id} ${member}`);
        const { source } = valueSourceOf(id).members.find((candidate) => candidate.member === member);
        for (const narrowed of Object.keys(question.form.narrow_by ?? {})) {
          const values = narrowValues(plan, question.form, narrowed);
          assert.ok(Array.isArray(values) && values.length > 0, `${id} ${member}`);
          const ruled = (list) => (list ?? []).filter((rule) => shortMember(source.records, rule.member) === narrowed);
          for (const rule of ruled(declared.requires)) assert.ok(values.every((value) => rule.values.includes(value)), `${id} ${member}`);
          for (const rule of ruled(declared.excludes)) assert.ok(values.every((value) => !rule.values.includes(value)), `${id} ${member}`);
        }
      }
    }
  }
  assert.ok(offered > 20 && refused > 200, `${offered} offered, ${refused} not offered`);
  t.diagnostic(`${bytes.length} inputs take a file's bytes: ${bytes.join(", ")}`);
  assert.ok(bytes.length >= 7, `${bytes.length}`);
  assert.ok(rules >= 2, String(rules));
});

test("every credential input is asked for in words that say it is never given in an answer, and never offers a file", async () => {
  let asked = 0;
  let inputs = 0;
  for (const id of liveOperations) {
    const form = await api.planning.form(id);
    const credentials = valueSourceOf(id).members.filter((member) => form.credential(member.member));
    if (credentials.length === 0) continue;
    inputs += credentials.length;
    const plan = await operationHandlers.operation_plan(api, { goal: { operations: [id] }, answers: {} });
    for (const member of credentials) {
      const question = questionsOf(plan).find((candidate) => candidate.ref === `g1/${member.member}`);
      if (question === undefined) continue;
      assert.match(question.ask, /is a credential\. Spotultra MCP never takes a credential in an answer.*made in the Fabric or Power BI portal/u, `${id} ${member.member}`);
      assert.equal(question.form.file, undefined, `${id} ${member.member}`);
      assert.equal(question.form.credential, credentialsConfig.accepts, `${id} ${member.member}`);
      assert.equal(question.form.credential_binding_name_only, undefined);
      asked += 1;
    }
  }
  assert.ok(asked >= 2 && inputs >= asked, `${asked} asked of ${inputs} credential inputs`);
});
