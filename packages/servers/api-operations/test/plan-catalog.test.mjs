import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { canonicalJson, digestHex } from "@spotultra/server-core";
import { buildPlan, conditionForms, parsePlanRequest, planView, requestAnswers } from "../dist/src/planning/index.js";
import { runCatalogView } from "../dist/src/runs/view.js";
import { planningCorpus } from "./fixtures/chains.mjs";
import { resolveValues } from "./support/catalog.mjs";

const corpus = planningCorpus();
const config = async (name) => JSON.parse(await readFile(new URL(`../config/planning/${name}.json`, import.meta.url), "utf8"));
const texts = await config("texts");
const where = await config("where");
const limits = await config("limits");

const datasetRef = "g1/path_parameters:datasetId";
const inGroup = { "g1/path_parameters:groupId": { from: "person", said: "in workspace ABC", match: { name: "ABC" } } };
const refreshGoal = { operations: ["power-bi/184"], need: { said: "refresh datasets" } };
const historyChild = { list: "power-bi/160", child: "power-bi/183" };

async function view(request) {
  const parsed = parsePlanRequest(request);
  return planView(await buildPlan(corpus, parsed), parsed);
}

function itemsRequest(word) {
  return {
    goal: { operations: ["fabric/2"], need: { said: `list every ${word} in workspace ABC` } },
    answers: { "g1/path_parameters:workspaceId": { from: "person", said: "in workspace ABC", match: { displayName: "ABC" } }, "g1/list": { from: "person", said: `every ${word}`, set: { where: { type: word } } } },
  };
}

test("expand changes only the view: the plan, its sha, inputs, questions, runnable and blocked stay the same, and so does condition_forms_seen", async () => {
  const plain = await view({ goal: refreshGoal, answers: inGroup });
  const expanded = await view({ goal: refreshGoal, answers: inGroup, expand: [historyChild] });
  const seen = await view({ goal: refreshGoal, answers: inGroup, condition_forms_seen: plain.condition_forms.sha256 });
  for (const other of [expanded, seen]) for (const field of ["plan_sha256", "inputs", "questions", "runnable", "blocked", "steps"]) assert.deepEqual(other[field], plain[field], field);
  const row = (result) => result.lists["power-bi/160"].conditions.find((condition) => condition.member === historyChild.child);
  assert.deepEqual(row(plain), { member: "power-bi/183", compare: "child_list", list: "Datasets_GetRefreshHistoryInGroup", conditions: 3 });
  const full = resolveValues([row(expanded)], expanded.value_sets)[0];
  assert.equal(full.conditions.length, row(plain).conditions);
  assert.deepEqual(full.operators, ["where", "none", "count_where"]);
  assert.ok(Array.isArray(full.count_comparisons) && Array.isArray(full.distinct_by));
  const others = (result) => result.lists["power-bi/160"].conditions.filter((condition) => condition.member !== historyChild.child);
  assert.deepEqual(resolveValues(others(expanded), expanded.value_sets), resolveValues(others(plain), plain.value_sets));
});

test("expand is refused for a list the plan does not show and for a member that is not one of its child lists, naming the valid ones with their list names", async () => {
  const refused = (expand, pattern) => assert.rejects(view({ goal: refreshGoal, answers: inGroup, expand }), (error) => error.code === "plan_request_invalid" && pattern.test(error.message), JSON.stringify(expand));
  await refused([{ list: "fabric/2", child: "power-bi/183" }], /expand may name only these lists, the ones with child lists: power-bi\/160$/u);
  await assert.rejects(view({ ...itemsRequest("dataset"), expand: [historyChild] }), (error) => error.code === "plan_request_invalid" && /no list in this plan has one/u.test(error.message));
  await refused([{ list: "power-bi/160", child: "name" }], /expand may name only these child lists of that list: power-bi\/183 \(Datasets_GetRefreshHistoryInGroup\), power-bi\/186 \([^)]+\)$/u);
  await refused([{ list: "power-bi/160", child: "power-bi/185" }], /child lists of that list: power-bi\/183/u);
  for (const malformed of [[], [{ list: "power-bi/160" }], [{ ...historyChild, also: true }], [{ list: "", child: "power-bi/183" }], "power-bi/160", Array.from({ length: limits.max_expand + 1 }, () => historyChild)]) await refused(malformed, /expand is a non-empty list/u);
  await assert.rejects(view({ goal: refreshGoal, answers: inGroup, condition_forms_seen: "" }), (error) => error.code === "plan_request_invalid");
});

test("the expanded child is the one the unknown-member refusal and the index row offer: exactly the same members, with list names, and none whose list cannot be read", async () => {
  const plain = await view({ goal: refreshGoal, answers: inGroup });
  const rows = plain.lists["power-bi/160"].conditions.filter((condition) => condition.compare === "child_list");
  const labels = rows.map((row) => `${row.member} (${row.list})`);
  await assert.rejects(view({ goal: refreshGoal, answers: inGroup, expand: [{ list: "power-bi/160", child: "unknown" }] }), (error) => error.message.endsWith(labels.join(", ")));
  await assert.rejects(view({ goal: refreshGoal, answers: { ...inGroup, [datasetRef]: { from: "person", said: "Failed", set: { where: { region: "Failed" } } } } }), (error) => error.code === "answer_form_invalid" && canonicalJson(error.message.split(": ").slice(1).join(": ").split(", ").filter((name) => name.includes(" ("))) === canonicalJson(labels));
  assert.ok(!labels.some((label) => label.startsWith("power-bi/185")));
});

test("a child condition stated without expand plans the same as before, and the list's own conditions come back on the goal step with mapped_from", async () => {
  const stated = await view({ goal: refreshGoal, answers: { ...inGroup, [datasetRef]: { from: "person", said: "every dataset with a refresh in status Failed", set: { where: { "power-bi/183": { where: { status: "Failed" } } } } } } });
  assert.equal(stated.runnable, true);
  const dataset = await view(itemsRequest("dataset"));
  assert.equal(dataset.runnable, true);
  assert.deepEqual(dataset.steps.find((step) => step.step === "g1").where, [{ member: "response:value[].type", compare: "fixed_values", applied: "after-reading", ref: "g1/list/where:type", value: "SemanticModel", mapped_from: "dataset" }]);
  const said = "datasets in workspace ABC with a refresh in status Failed";
  const child = await view({ goal: { operations: ["power-bi/160"], need: { said } }, answers: { "g1/path_parameters:groupId": { from: "person", said, match: { name: "ABC" } }, "g1/list": { from: "person", said, set: { where: { "power-bi/183": { where: { status: "Failed" } } } } } } });
  assert.equal(child.runnable, true);
  const echoed = child.steps.find((step) => step.step === "g1").where;
  assert.deepEqual(echoed.map((condition) => [condition.ref, condition.compare, condition.child?.operation]), [["g1/list/where:power-bi/183", "child_list", "power-bi/183"]]);
  assert.deepEqual(echoed[0].child.where.map((condition) => [condition.ref, condition.value]), [["g1/list/where:power-bi/183/where:status", "Failed"]]);
  const unanswered = await view({ goal: { operations: ["fabric/2"], need: { said: "list items" } }, answers: {} });
  assert.ok(unanswered.steps.every((step) => step.where === undefined));
});

test("condition_forms carries the texts with a sha256 over every text, and a matching condition_forms_seen leaves the texts out", async () => {
  const plain = await view({ goal: refreshGoal, answers: inGroup });
  const forms = plain.condition_forms;
  const all = { expressions: where.expressions_says, absent: texts.absent_says, several_values: texts.several_values_says, fragment: texts.fragment_says, bounds: texts.bounds_says, child_list: texts.child_list_says };
  assert.equal(forms.sha256, digestHex(canonicalJson(all)));
  for (const name of Object.keys(all)) assert.notEqual(digestHex(canonicalJson({ ...all, [name]: `${all[name]} ` })), forms.sha256, name);
  assert.deepEqual(Object.keys(forms.texts), forms.names);
  assert.ok(forms.names.every((name) => forms.texts[name] === all[name]));
  assert.deepEqual((await view({ goal: refreshGoal, answers: inGroup, condition_forms_seen: forms.sha256 })).condition_forms, { sha256: forms.sha256, names: forms.names });
  assert.deepEqual((await view({ goal: refreshGoal, answers: inGroup, condition_forms_seen: "0".repeat(64) })).condition_forms, forms);
  assert.equal(Object.values(plain.lists).some((list) => list.expressions !== undefined), false);
});

test("the child_list text says the row gives a count and expand gives the conditions, and no longer says the schema is published in the row", () => {
  assert.match(texts.child_list_says, /conditions gives how many conditions/u);
  assert.match(texts.child_list_says, /expand: \[\{"list"/u);
  assert.match(texts.child_list_says, /latest: true/u);
  assert.match(texts.child_list_says, /incomplete/u);
  assert.match(texts.child_list_says, /complete_below, it is decided only when fewer records than that are read, and a date bound does not change that/u);
  assert.match(texts.child_list_says, /retained_from, only within the window that field keeps, so only there does a where bounding that field/u);
  assert.match(texts.child_list_says, /A where that finds a match is decided, and so is latest_where when that list's ordering shows includes_newest/u);
  assert.doesNotMatch(texts.child_list_says, /child schema is published under conditions/u);
});

test("an enumeration repeated in lists is sent once under value_sets, one used once stays inline, and resolving gives back every value and meaning", () => {
  const type = { values: ["Report", "SemanticModel"], meanings: { SemanticModel: ["dataset"] } };
  const state = { values: ["Active", "Removed"] };
  const lists = {
    a: { list: "A", conditions: [{ member: "type", compare: "fixed_values", ...type }, { member: "state", compare: "fixed_values", ...state }], forms: ["absent"] },
    b: { list: "B", conditions: [{ member: "kind", compare: "fixed_values", ...type }, { member: "x/1", compare: "child_list", list: "X", conditions: [{ member: "type", compare: "fixed_values", ...type }] }] },
  };
  const shown = conditionForms(lists);
  assert.deepEqual(shown.value_sets, { v0: type });
  assert.equal(shown.lists.a.conditions[0].values_in, "v0");
  assert.equal(shown.lists.a.conditions[0].values, undefined);
  assert.equal(shown.lists.a.conditions[0].meanings, undefined);
  assert.deepEqual(shown.lists.a.conditions[1], lists.a.conditions[1]);
  assert.equal(shown.lists.b.conditions[1].conditions[0].values_in, "v0");
  for (const key of Object.keys(lists)) assert.deepEqual(resolveValues(shown.lists[key].conditions, shown.value_sets), lists[key].conditions);
  assert.equal(conditionForms({ a: lists.a }).value_sets, undefined);
});

test("questions never use values_in: answer forms keep their values inline", async () => {
  const asked = await view({ goal: { operations: ["fabric/2"], need: { said: "list items" } }, answers: {} });
  assert.doesNotMatch(JSON.stringify(asked.questions), /values_in/u);
});

test("every answer form turns back into the request form it was parsed from, so a request built from parsed answers parses the same", async () => {
  const answers = {
    ...itemsRequest("dataset").answers,
    "g1/body:items": { from: "person", said: "the two", each: [{ from: "person", said: "one", id: "a" }, { from: "person", said: "two", match: { displayName: "b" } }] },
    "g1/body:rows": { from: "person", said: "rows", each: [{ name: "first" }, { name: "second" }] },
    "g1/body:token": { from: "run", token: "t-1" },
    "g1/body:same": { from: "person", said: "the same", same_as: "g1/body:items" },
    "g1/body:file": { from: "person", said: "this file", file: "report.pbix" },
    "g1/body:value": { from: "client", value: null },
    "g1/choice:body:target": { from: "person", said: "branch a", branch: "a" },
    "g1/body:copied": { from: "person", said: "from each record", from_record: { set: "g1/body:items", member: "displayName" } },
    "g1/body:all": { from: "person", said: "every one", set: "all" },
    "g1/body:folder": { from: "person", said: "in folder out", set: { folder: "out" } },
    "g1/body:files": { from: "person", said: "a and b", set: { files: ["a.pbix", "b.pbix"] } },
  };
  const parsed = parsePlanRequest({ goal: itemsRequest("dataset").goal, answers });
  const back = requestAnswers(parsed.answers);
  assert.deepEqual(back, answers);
  assert.deepEqual(parsePlanRequest({ goal: parsed.goal, answers: back }), parsed);
});

test("a run re-planned with answers given since it started names its merged answers in expand_with, and that request expands to the run's plan with every condition of its lists", async () => {
  const first = parsePlanRequest({ goal: refreshGoal, answers: {} });
  const merged = parsePlanRequest({ goal: refreshGoal, answers: { ...requestAnswers(first.answers), ...inGroup } });
  const plan = await buildPlan(corpus, merged);
  const shown = runCatalogView({ plan, request: merged, questions: plan.questions });
  const route = shown.expand_with;
  assert.deepEqual(route.request, { goal: refreshGoal, answers: inGroup });
  assert.equal(route.plan_sha256, plan.plan_sha256);
  assert.notEqual(route.plan_sha256, (await buildPlan(corpus, first)).plan_sha256);
  const children = shown.lists["power-bi/160"].conditions.filter((row) => row.compare === "child_list").map((row) => ({ list: "power-bi/160", child: row.member }));
  const expanded = await view({ ...route.request, expand: children });
  assert.equal(expanded.plan_sha256, route.plan_sha256);
  const full = resolveValues(expanded.lists["power-bi/160"].conditions, expanded.value_sets);
  const byMember = new Map(full.map((row) => [row.member, row]));
  assert.ok(children.length > 0 && children.every(({ child }) => Array.isArray(byMember.get(child)?.conditions)));
  assert.deepEqual(resolveValues(shown.lists["power-bi/160"].conditions, shown.value_sets).map((row) => row.compare === "child_list" ? byMember.get(row.member) : row), full);
  assert.equal(runCatalogView({ plan, request: merged, questions: [] }).expand_with, undefined);
});
