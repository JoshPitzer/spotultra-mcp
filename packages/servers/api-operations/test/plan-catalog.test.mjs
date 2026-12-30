import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { canonicalJson } from "@spotultra/server-core";
import { buildPlan, parsePlanRequest, planView } from "../dist/src/planning/index.js";
import { listsView } from "../dist/src/planning/view.js";
import { ReplyForms } from "../dist/src/planning/reply-tables.js";
import { requestAnswers } from "../dist/src/planning/request.js";
import { runCatalogView } from "../dist/src/runs/view.js";
import { operationHandlers } from "../dist/src/server/operations.js";
import { planningCorpus } from "./fixtures/chains/planning-corpus.mjs";
import { sharedRuntime } from "./support/corpus.mjs";
import { rowsOf, stepEntries } from "./support/plan-groups.mjs";
import { offeredNames } from "./support/field-tree.mjs";
import { refusedRef } from "./support/refusals.mjs";

const corpus = planningCorpus();
const config = async (name) => JSON.parse(await readFile(new URL(`../config/planning/${name}.json`, import.meta.url), "utf8"));
const limits = await config("limits");

const datasetRef = "g1/path_parameters:datasetId";
const inGroup = { "g1/path_parameters:groupId": { match: { name: "ABC" } } };
const refreshGoal = { operations: ["power-bi/184"] };
const historyChild = { list: "power-bi/160", child: "power-bi/183" };

async function view(request) {
  const parsed = parsePlanRequest(request);
  return planView(await buildPlan(corpus, parsed), parsed);
}

function internal(request) {
  return buildPlan(corpus, parsePlanRequest(request));
}

function resolved(reply, rows) {
  return rows.map(({ values, operators, ...row }) => ({ ...row, ...(operators === undefined || operators === null ? {} : { operators: reply.operators[operators] }), ...(values === undefined || values === null ? {} : { values: reply.values[values] }) }));
}

function childRows(reply, key) {
  return rowsOf(reply.lists[key].child_lists, "member");
}

function itemsRequest(word) {
  return {
    goal: { operations: ["fabric/2"] },
    answers: { "g1/path_parameters:workspaceId": { match: { displayName: "ABC" } }, "g1/list": { set: { where: { type: word } } } },
  };
}

test("expand changes only the view: the inputs, questions, runnable, blocked and steps stay the same", async () => {
  const plainRequest = { goal: refreshGoal, answers: inGroup, lists: true };
  const plain = await view(plainRequest);
  const expanded = await view({ ...plainRequest, expand: [historyChild] });
  for (const field of ["questions", "forms", "runnable", "blocked"]) assert.deepEqual(expanded[field], plain[field], field);
  const [before, after] = [await internal(plainRequest), await internal({ ...plainRequest, expand: [historyChild] })];
  for (const field of ["inputs", "questions", "runnable", "blocked", "steps"]) assert.deepEqual(after[field], before[field], field);
  const row = (result) => childRows(result, "power-bi/160").find((condition) => condition.member === historyChild.child);
  assert.deepEqual(row(plain), { member: "power-bi/183", list: "Datasets_GetRefreshHistoryInGroup", conditions: 3 });
  const full = row(expanded).expanded;
  assert.equal(rowsOf(full.conditions).length, row(plain).conditions);
  assert.deepEqual(full.operators, ["where", "none", "count_where"]);
  assert.ok(Array.isArray(full.count_comparisons) && Array.isArray(full.distinct_by));
  const others = (result) => resolved(result, rowsOf(result.lists["power-bi/160"].conditions));
  assert.deepEqual(others(expanded), others(plain));
});

test("expand is refused for a list the plan does not show and for a member that is not one of its child lists, naming the valid ones with their list names", async () => {
  const refused = (expand, pattern) => assert.rejects(view({ goal: refreshGoal, answers: inGroup, expand }), (error) => error.code === "plan_request_invalid" && pattern.test(error.message), JSON.stringify(expand));
  await refused([{ list: "fabric/2", child: "power-bi/183" }], /expand may name only these lists, the ones with child lists: power-bi\/160$/u);
  await assert.rejects(view({ ...itemsRequest("dataset"), expand: [historyChild] }), (error) => error.code === "plan_request_invalid" && /no list in this plan has one/u.test(error.message));
  await refused([{ list: "power-bi/160", child: "name" }], /expand may name only these child lists of that list: power-bi\/183 \(Datasets_GetRefreshHistoryInGroup\), power-bi\/186 \([^)]+\)$/u);
  await refused([{ list: "power-bi/160", child: "power-bi/185" }], /child lists of that list: power-bi\/183/u);
  for (const malformed of [[], [{ list: "power-bi/160" }], [{ ...historyChild, also: true }], [{ list: "", child: "power-bi/183" }], "power-bi/160", Array.from({ length: limits.max_expand + 1 }, () => historyChild)]) await refused(malformed, /expand is a non-empty list/u);
});

test("the expanded child is the one the unknown-member refusal and the index row offer: exactly the same members, with list names, and none whose list cannot be read", async () => {
  const plain = await view({ goal: refreshGoal, answers: inGroup, lists: true });
  const rows = childRows(plain, "power-bi/160");
  const labels = rows.map((row) => `${row.member} (${row.list})`);
  await assert.rejects(view({ goal: refreshGoal, answers: inGroup, expand: [{ list: "power-bi/160", child: "unknown" }] }), (error) => error.message.endsWith(labels.join(", ")));
  await assert.rejects(view({ goal: refreshGoal, answers: { ...inGroup, [datasetRef]: { set: { where: { region: "Failed" } } } } }), (error) => error.code === "answers_refused" && refusedRef(error) === datasetRef && canonicalJson(offeredNames(error).filter((name) => name.includes(" ("))) === canonicalJson(labels));
  assert.ok(!labels.some((label) => label.startsWith("power-bi/185")));
});

test("a child condition stated without expand plans the same as before, and the list's own conditions come back on the goal step with mapped_from", async () => {
  const stated = await view({ goal: refreshGoal, answers: { ...inGroup, [datasetRef]: { set: { where: { "power-bi/183": { where: { status: "Failed" } } } } } } });
  assert.equal(stated.runnable, true);
  const dataset = await internal(itemsRequest("dataset"));
  assert.equal(dataset.runnable, true);
  assert.deepEqual(stepEntries(dataset).find((step) => step.step === "g1").where, [{ member: "response:value[].type", compare: "fixed_values", applied: "after-reading", ref: "g1/list/where:type", value: "SemanticModel", mapped_from: "dataset" }]);
  const child = await internal({ goal: { operations: ["power-bi/160"] }, answers: { "g1/path_parameters:groupId": { match: { name: "ABC" } }, "g1/list": { set: { where: { "power-bi/183": { where: { status: "Failed" } } } } } } });
  assert.equal(child.runnable, true);
  const echoed = stepEntries(child).find((step) => step.step === "g1").where;
  assert.deepEqual(echoed.map((condition) => [condition.ref, condition.compare, condition.child?.operation]), [["g1/list/where:power-bi/183", "child_list", "power-bi/183"]]);
  assert.deepEqual(echoed[0].child.where.map((condition) => [condition.ref, condition.value]), [["g1/list/where:power-bi/183/where:status", "Failed"]]);
  const unanswered = await internal({ goal: { operations: ["fabric/2"] }, answers: {} });
  assert.ok(stepEntries(unanswered).every((step) => step.where === undefined));
});

test("lists carry only their conditions and child lists: the condition forms they take are named in the operation_plan instructions, not in the reply", async () => {
  const plain = await view({ goal: refreshGoal, answers: inGroup, lists: true });
  assert.equal(plain.condition_forms, undefined);
  assert.ok(Object.values(plain.lists).every((list) => Object.keys(list).every((key) => ["conditions", "child_lists"].includes(key))));
  assert.ok(Object.values((await internal({ goal: refreshGoal, answers: inGroup, lists: true })).lists).every((list) => list.forms === undefined));
});

test("an enumeration repeated in lists is sent once under values, each condition names its key, and resolving gives back every value", () => {
  const type = { values: ["Report", "SemanticModel"] };
  const state = { values: ["Active", "Removed"] };
  const lists = {
    a: { list: "A", conditions: [{ member: "type", compare: "fixed_values", ...type }, { member: "state", compare: "fixed_values", ...state }] },
    b: { list: "B", conditions: [{ member: "kind", compare: "fixed_values", ...type }, { member: "x/1", compare: "child_list", list: "X", conditions: [{ member: "type", compare: "fixed_values", ...type }] }] },
  };
  const forms = new ReplyForms();
  const shown = listsView(lists, undefined, forms).lists;
  const { values } = forms.toJson();
  assert.deepEqual(values, { v1: type.values, v2: state.values });
  assert.deepEqual(rowsOf(shown.a.conditions), [{ member: "type", compare: "fixed_values", values: "v1" }, { member: "state", compare: "fixed_values", values: "v2" }]);
  assert.deepEqual(rowsOf(shown.b.conditions), [{ member: "kind", compare: "fixed_values", values: "v1" }]);
  const [child] = rowsOf(shown.b.child_lists);
  assert.deepEqual([child.member, child.list, child.conditions], ["x/1", "X", 1]);
  assert.deepEqual(rowsOf(child.expanded.conditions).map((row) => values[row.values]), [type.values]);
  const single = new ReplyForms();
  listsView({ a: lists.a }, undefined, single);
  assert.deepEqual(Object.keys(single.toJson().values), ["v1", "v2"]);
});

test("an operator list repeated in lists is sent once under operators, each condition names its key, and resolving gives back every operator", async () => {
  const text = ["any_of", "none_of", "starts_with", "ends_with", "contains", "absent", "present"];
  const several = ["any_of", "none_of", "absent", "present"];
  const lists = {
    a: { list: "A", conditions: [{ member: "name", compare: "value", operators: text }, { member: "owner", compare: "value", operators: text }, { member: "type", compare: "fixed_values", operators: several, values: ["Report"] }] },
    b: { list: "B", conditions: [{ member: "title", compare: "value", operators: text }, { member: "x/1", compare: "child_list", list: "X", operators: ["where", "none"], conditions: [{ member: "kind", compare: "identity", operators: several }] }] },
  };
  const forms = new ReplyForms();
  const shown = listsView(lists, undefined, forms).lists;
  const { operators } = forms.toJson();
  assert.deepEqual(operators, { o1: text, o2: several });
  assert.deepEqual(rowsOf(shown.a.conditions), [{ member: "name", compare: "value", operators: "o1" }, { member: "owner", compare: "value", operators: "o1" }, { member: "type", compare: "fixed_values", operators: "o2", values: "v1" }]);
  assert.deepEqual(rowsOf(shown.b.conditions), [{ member: "title", compare: "value", operators: "o1" }]);
  const [child] = rowsOf(shown.b.child_lists);
  assert.deepEqual(rowsOf(child.expanded.conditions).map((row) => operators[row.operators]), [several]);
  assert.equal(new ReplyForms().toJson().operators, undefined);
  const plain = await view({ goal: refreshGoal, answers: inGroup, lists: true });
  const rows = Object.values(plain.lists).flatMap((list) => rowsOf(list.conditions));
  assert.ok(rows.length > 0 && rows.every((row) => row.operators === undefined || Array.isArray(plain.operators[row.operators])));
  assert.equal(new Set(Object.values(plain.operators).map((list) => JSON.stringify(list))).size, Object.keys(plain.operators).length);
});

test("the records that hold an ID are sent once under record_sources, every input that takes the ID names their key, and an input whose own record is the only one has none", async () => {
  const sources = (reply) => rowsOf(reply.optional).map((row) => ({ ref: row.ref, from: reply.forms[row.form].from_record })).filter((row) => row.from !== undefined);
  const folders = ["POST /v1/workspaces/{}/notebooks", "POST /v1/workspaces/{}/environments", "POST /v1/workspaces/{}/dataPipelines"];
  const runtime = await sharedRuntime();
  const planned = (references) => operationHandlers.operation_plan(runtime, { goal: { operations: references.map((reference) => runtime.catalog.resolve(reference)) }, answers: {} });
  const several = await planned(folders);
  const inputs = sources(several);
  assert.deepEqual(inputs.map((row) => row.ref), folders.map((_, index) => `g${index + 1}/body:folderId`));
  assert.deepEqual([...new Set(inputs.map((row) => row.from))], Object.keys(several.record_sources));
  assert.equal(Object.keys(several.record_sources).length, 1);
  assert.deepEqual(rowsOf(several.record_sources[inputs[0].from]), inputs.map((row) => ({ set: row.ref, members: ["parentFolderId"] })));
  const alone = await planned(folders.slice(0, 1));
  assert.deepEqual(sources(alone), []);
  assert.equal(alone.record_sources, undefined);
});

test("questions never use values_in: answer forms name a values key instead of repeating the values", async () => {
  const asked = await view({ goal: { operations: ["fabric/2"] }, answers: {} });
  assert.doesNotMatch(JSON.stringify(asked), /values_in/u);
  for (const form of Object.values(asked.forms ?? {})) if (form.values !== undefined) assert.ok(Array.isArray(asked.values[form.values]), JSON.stringify(form));
});

test("every answer form turns back into the request form it was parsed from, so a request built from parsed answers parses the same", async () => {
  const answers = {
    ...itemsRequest("dataset").answers,
    "g1/body:items": { each: [{ id: "a" }, { match: { displayName: "b" } }] },
    "g1/body:rows": { each: [{ name: "first" }, { name: "second" }] },
    "g1/body:token": { token: "t-1" },
    "g1/body:same": { same_as: "g1/body:items" },
    "g1/body:file": { file: "report.pbix" },
    "g1/body:value": { value: null },
    "g1/choice:body:target": { branch: "a" },
    "g1/body:copied": { from_record: { set: "g1/body:items", member: "displayName" } },
    "g1/body:all": { set: "all" },
    "g1/body:folder": { set: { folder: "out" } },
    "g1/body:files": { set: { files: ["a.pbix", "b.pbix"] } },
  };
  const parsed = parsePlanRequest({ goal: itemsRequest("dataset").goal, answers });
  const back = requestAnswers(parsed.answers);
  assert.deepEqual(back, answers);
  assert.deepEqual(parsePlanRequest({ goal: parsed.goal, answers: back }), parsed);
});

test("a run re-planned with answers given since it started shows its lists, and the plan request with its merged answers expands each child list to every condition", async () => {
  const first = parsePlanRequest({ goal: refreshGoal, answers: {} });
  const merged = parsePlanRequest({ goal: refreshGoal, answers: { ...requestAnswers(first.answers), ...inGroup } });
  const plan = await buildPlan(corpus, merged);
  const forms = new ReplyForms();
  const shown = { ...runCatalogView({ plan, questions: plan.questions }, forms), ...forms.toJson() };
  assert.equal(shown.expand_with, undefined);
  assert.deepEqual(requestAnswers(merged.answers), inGroup);
  const children = rowsOf(shown.lists["power-bi/160"].child_lists).map((row) => ({ list: "power-bi/160", child: row.member }));
  const expanded = await view({ goal: refreshGoal, answers: requestAnswers(merged.answers), expand: children });
  const byMember = new Map(childRows(expanded, "power-bi/160").map((row) => [row.member, row]));
  assert.ok(children.length > 0 && children.every(({ child }) => byMember.get(child)?.expanded !== undefined && rowsOf(byMember.get(child).expanded.conditions).length === byMember.get(child).conditions));
  assert.deepEqual(resolved(shown, rowsOf(shown.lists["power-bi/160"].conditions)), resolved(expanded, rowsOf(expanded.lists["power-bi/160"].conditions)));
  assert.deepEqual(runCatalogView({ plan, questions: [] }), {});
});
