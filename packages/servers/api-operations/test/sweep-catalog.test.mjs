import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { operationHandlers } from "../dist/src/server/operations.js";
import { buildPlan, parsePlanRequest } from "../dist/src/planning/index.js";
import { runCatalogView } from "../dist/src/runs/view.js";
import { corpusSweep, sharedRuntime } from "./support/corpus.mjs";
import { liveOperations } from "./support/generate.mjs";
import { childMembers, expandedList, isChild, resolveValues } from "./support/catalog.mjs";

const settings = JSON.parse(readFileSync(new URL("./support/settings.json", import.meta.url), "utf8"));
const refs = JSON.parse(readFileSync(new URL("../config/planning/refs.json", import.meta.url), "utf8"));
const where = JSON.parse(readFileSync(new URL("../config/planning/where.json", import.meta.url), "utf8"));
const api = await sharedRuntime();
const requestFor = (id) => ({ goal: { operations: [id], need: { said: "sweep" } }, answers: {} });

const firstPlans = [];
for (const id of liveOperations) firstPlans.push({ id, request: requestFor(id), view: await operationHandlers.operation_plan(api, requestFor(id)) });

function valuesIn(rows) {
  return rows.flatMap((row) => [...(row.values_in === undefined ? [] : [row.values_in]), ...(Array.isArray(row.conditions) ? valuesIn(row.conditions) : [])]);
}

test("every first plan with no answers stays within the byte budget", corpusSweep, () => {
  const sizes = firstPlans.map(({ id, view }) => ({ id, bytes: JSON.stringify(view).length })).sort((left, right) => right.bytes - left.bytes);
  const largest = sizes.slice(0, settings.plan_budget_shown).map((entry) => `${entry.id} ${entry.bytes}`).join(", ");
  assert.ok(sizes[0].bytes <= settings.plan_budget_bytes, `largest first plans: ${largest}`);
});

test("every child list row expands to that list's full entry: the row's count, latest and incomplete follow from it, nothing else in the plan changes, and own conditions are unchanged", corpusSweep, async () => {
  const done = new Set();
  const counts = { lists: 0, rows: 0, incomplete: 0, latest: 0 };
  for (const { id, request, view } of firstPlans) {
    for (const [key, list] of Object.entries(view.lists ?? {})) {
      if (done.has(key)) continue;
      done.add(key);
      counts.lists += 1;
      const members = childMembers(list);
      if (!members.length) continue;
      const again = await operationHandlers.operation_plan(api, { ...request, expand: [{ list: key, child: members[0] }] });
      for (const field of ["plan_sha256", "inputs", "questions", "runnable", "blocked", "steps"]) assert.deepEqual(again[field], view[field], `${id} ${key} ${field}`);
      const own = (shown) => resolveValues(shown.lists[key].conditions, shown.value_sets).filter((row) => !isChild(row));
      assert.deepEqual(own(again), own(view), `${id} ${key}: own conditions`);
      const full = await expandedList(api, request, key, members);
      for (const row of list.conditions.filter(isChild)) {
        counts.rows += 1;
        const expanded = full.get(row.member);
        assert.ok(expanded !== undefined, `${key} ${row.member} expands`);
        assert.deepEqual(Object.keys(row).filter((field) => !["member", "compare", "list", "conditions", "latest", "incomplete"].includes(field)), [], `${key} ${row.member}: row fields`);
        assert.equal(row.list, expanded.list);
        assert.equal(row.conditions, expanded.conditions.length, `${key} ${row.member}: count`);
        assert.ok(expanded.conditions.every((condition) => typeof condition.member === "string" && !isChild(condition)), `${key} ${row.member}: one level`);
        const latest = expanded.operators.includes(where.syntax.latest);
        assert.equal(row.latest === true, latest, `${key} ${row.member}: latest`);
        assert.equal(latest, expanded.ordering !== undefined, `${key} ${row.member}: latest needs ordering`);
        if (latest) counts.latest += 1;
        const incomplete = expanded.coverage?.complete === false;
        assert.equal(row.incomplete !== undefined, incomplete, `${key} ${row.member}: incomplete`);
        if (!incomplete) continue;
        counts.incomplete += 1;
        assert.deepEqual(row.incomplete, Object.fromEntries(refs.incomplete_facts.filter((fact) => expanded.coverage[fact] !== undefined).map((fact) => [fact, expanded.coverage[fact]])), `${key} ${row.member}: incomplete facts`);
      }
    }
  }
  assert.ok(counts.lists >= 100 && counts.rows > 0 && counts.incomplete > 0 && counts.latest > 0, JSON.stringify(counts));
});

test("value_sets hold only enumerations used more than once, every values_in resolves, and questions keep their values inline", corpusSweep, () => {
  for (const { id, view } of firstPlans) {
    const used = Object.values(view.lists ?? {}).flatMap((list) => valuesIn(list.conditions));
    const sets = view.value_sets ?? {};
    assert.ok(used.every((key) => sets[key] !== undefined && Array.isArray(sets[key].values)), `${id}: values_in resolves`);
    assert.ok(Object.keys(sets).every((key) => used.filter((entry) => entry === key).length >= 2), `${id}: a value set used once`);
    assert.doesNotMatch(JSON.stringify(view.questions), /values_in/u, id);
  }
});

test("a matching condition_forms_seen leaves the texts out of any plan and a missing one keeps them", corpusSweep, async () => {
  const withForms = firstPlans.find(({ view }) => view.condition_forms?.texts !== undefined);
  const again = await operationHandlers.operation_plan(api, { ...withForms.request, condition_forms_seen: withForms.view.condition_forms.sha256 });
  assert.deepEqual(again.condition_forms, { sha256: withForms.view.condition_forms.sha256, names: withForms.view.condition_forms.names });
  assert.ok(firstPlans.every(({ view }) => view.condition_forms === undefined || view.condition_forms.sha256 === withForms.view.condition_forms.sha256 && view.condition_forms.texts !== undefined));
});

test("a run stopped on a first plan's questions shows the same list catalog as the plan, so the expand check above holds for run views too, and names a working expand route", corpusSweep, async () => {
  let routes = 0;
  for (const { id, request, view } of firstPlans) {
    const asked = new Set(view.questions.map((question) => question.answer_forms.set?.conditions_in).filter((key) => key !== undefined));
    if (!asked.size) continue;
    const parsed = parsePlanRequest(request);
    const plan = await buildPlan(api.planning, parsed);
    const shown = runCatalogView({ plan, request: parsed, questions: plan.questions });
    assert.deepEqual(Object.keys(shown.lists).sort(), [...asked].sort(), id);
    for (const key of asked) assert.deepEqual(resolveValues(shown.lists[key].conditions, shown.value_sets), resolveValues(view.lists[key].conditions, view.value_sets), `${id} ${key}`);
    assert.equal(shown.condition_forms.sha256, view.condition_forms.sha256, id);
    const children = [...asked].some((key) => view.lists[key].conditions.some(isChild));
    assert.equal(shown.expand_with !== undefined, children, `${id} expand_with`);
    if (!children) continue;
    routes += 1;
    assert.equal(shown.expand_with.plan_sha256, view.plan_sha256, id);
    assert.deepEqual(shown.expand_with.request, request, id);
  }
  assert.ok(routes > 0);
});
