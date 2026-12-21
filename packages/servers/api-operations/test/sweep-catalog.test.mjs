import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { operationHandlers } from "../dist/src/server/operations.js";
import { buildPlan, parsePlanRequest } from "../dist/src/planning/index.js";
import { runCatalogView } from "../dist/src/runs/view.js";
import { corpusSweep, sharedRuntime } from "./support/corpus.mjs";
import { liveOperations } from "./support/generate.mjs";
import { planOf, rowsOf } from "./support/plan-groups.mjs";
import { ReplyForms } from "../dist/src/planning/reply-tables.js";

const settings = JSON.parse(readFileSync(new URL("./support/settings.json", import.meta.url), "utf8"));
const refs = JSON.parse(readFileSync(new URL("../config/planning/refs.json", import.meta.url), "utf8"));
const where = JSON.parse(readFileSync(new URL("../config/planning/where.json", import.meta.url), "utf8"));
const limits = JSON.parse(readFileSync(new URL("../config/planning/limits.json", import.meta.url), "utf8"));
const api = await sharedRuntime();
const requestFor = (id) => ({ goal: { operations: [id] }, answers: {} });

const firstPlans = [];
for (const id of liveOperations) firstPlans.push({ id, request: requestFor(id), view: await operationHandlers.operation_plan(api, requestFor(id)), listed: await operationHandlers.operation_plan(api, { ...requestFor(id), lists: true }) });

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
}

function conditionRows(list, sets = {}) {
  const keyed = (row, field) => row[field] === undefined || row[field] === null ? {} : { [field]: sets[field][row[field]] };
  return rowsOf(list?.conditions, "member").map((row) => ({ ...row, ...keyed(row, "operators"), ...keyed(row, "values") }));
}

function childRows(list) {
  return rowsOf(list?.child_lists, "member");
}

async function expandedRows(request, key, members) {
  const rows = new Map();
  for (let start = 0; start < members.length; start += limits.max_expand) {
    const chunk = members.slice(start, start + limits.max_expand);
    const view = await operationHandlers.operation_plan(api, { ...request, expand: chunk.map((child) => ({ list: key, child })) });
    for (const row of childRows(view.lists[key])) if (chunk.includes(row.member) && row.expanded !== undefined) rows.set(row.member, { ...row, rows: conditionRows(row.expanded, view), children: childRows(row.expanded) });
  }
  return rows;
}

function resolvedForms(view) {
  const values = view.values ?? {};
  return Object.fromEntries(Object.entries(view.forms ?? {}).map(([key, form]) => [key, {
    ...form,
    ...(typeof form.values === "string" ? { values: values[form.values] } : {}),
    ...(form.narrow_by === undefined ? {} : { narrow_by: Object.fromEntries(Object.entries(form.narrow_by).map(([member, entry]) => [member, values[entry]])) }),
  }]));
}

function offeredLists(view) {
  return new Set(Object.values(view.forms ?? {}).map((form) => form.set).filter((key) => typeof key === "string"));
}

function formKeysIn(view) {
  const keys = [...rowsOf(view.questions), ...rowsOf(view.optional)].map((row) => row.form);
  for (const form of Object.values(view.forms ?? {})) for (const row of rowsOf(form.branch)) keys.push(...Object.values(row.forms ?? {}));
  return keys;
}

function valueKeysIn(view) {
  const keys = [];
  for (const form of Object.values(view.forms ?? {})) {
    if (typeof form.values === "string") keys.push(form.values);
    keys.push(...Object.values(form.narrow_by ?? {}));
  }
  for (const list of Object.values(view.lists ?? {})) {
    keys.push(...rowsOf(list.conditions, "member").map((row) => row.values).filter((key) => key !== undefined && key !== null));
    for (const child of childRows(list)) if (child.expanded !== undefined) keys.push(...rowsOf(child.expanded.conditions, "member").map((row) => row.values).filter((key) => key !== undefined && key !== null));
  }
  return keys;
}

test("every first plan with no answers stays within the byte budget", corpusSweep, () => {
  const sizes = firstPlans.map(({ id, view }) => ({ id, bytes: JSON.stringify(view).length })).sort((left, right) => right.bytes - left.bytes);
  const largest = sizes.slice(0, settings.plan_budget_shown).map((entry) => `${entry.id} ${entry.bytes}`).join(", ");
  assert.ok(sizes[0].bytes <= settings.plan_budget_bytes, `largest first plans: ${largest}`);
});

test("every child list row expands to that list's full entry: the row's count, latest and incomplete follow from it, nothing else in the plan changes but the expanded list's entry, and own conditions are unchanged", corpusSweep, async () => {
  const done = new Set();
  const counts = { lists: 0, rows: 0, incomplete: 0, latest: 0 };
  for (const { id, request, view, listed } of firstPlans) {
    const internal = await planOf(api, request);
    for (const [key, list] of Object.entries(listed.lists ?? {})) {
      if (done.has(key)) continue;
      done.add(key);
      counts.lists += 1;
      const members = childRows(list).map((row) => row.member);
      if (!members.length) continue;
      const expand = [{ list: key, child: members[0] }];
      const again = await operationHandlers.operation_plan(api, { ...request, expand });
      const rebuilt = await planOf(api, { ...request, expand });
      for (const field of ["plan_sha256", "inputs", "runnable", "blocked", "steps", "questions"]) assert.deepEqual(rebuilt[field], internal[field], `${id} ${key} ${field}`);
      for (const field of ["runnable", "questions", "optional", "blocked"]) assert.deepEqual(again[field], view[field], `${id} ${key} ${field}`);
      assert.deepEqual(resolvedForms(again), resolvedForms(view), `${id} ${key} forms`);
      assert.deepEqual(Object.keys(again.lists).sort(), [...new Set([...Object.keys(view.lists ?? {}), key])].sort(), `${id} ${key} lists`);
      for (const other of Object.keys(view.lists ?? {}).filter((entry) => entry !== key)) assert.deepEqual(conditionRows(again.lists[other], again), conditionRows(view.lists[other], view), `${id} ${other}: other lists`);
      assert.deepEqual(conditionRows(again.lists[key], again), conditionRows(listed.lists[key], listed), `${id} ${key}: own conditions`);
      const full = await expandedRows(request, key, members);
      for (const row of childRows(list)) {
        counts.rows += 1;
        const expanded = full.get(row.member);
        assert.ok(expanded !== undefined, `${key} ${row.member} expands`);
        assert.deepEqual(Object.keys(row).filter((field) => !["member", "list", "conditions", "latest", "incomplete"].includes(field)), [], `${key} ${row.member}: row fields`);
        assert.equal(row.list, expanded.list);
        assert.equal(row.conditions, expanded.rows.length, `${key} ${row.member}: count`);
        assert.ok(expanded.children.length === 0 && expanded.rows.every((condition) => typeof condition.member === "string"), `${key} ${row.member}: one level`);
        const latest = expanded.expanded.operators.includes(where.syntax.latest);
        assert.equal(row.latest === true, latest, `${key} ${row.member}: latest`);
        assert.equal(latest, expanded.expanded.ordering !== undefined, `${key} ${row.member}: latest needs ordering`);
        if (latest) counts.latest += 1;
        const incomplete = expanded.expanded.coverage?.complete === false;
        assert.equal(row.incomplete !== undefined, incomplete, `${key} ${row.member}: incomplete`);
        if (!incomplete) continue;
        counts.incomplete += 1;
        assert.deepEqual(row.incomplete, Object.fromEntries(refs.incomplete_facts.filter((fact) => expanded.expanded.coverage[fact] !== undefined).map((fact) => [fact, expanded.expanded.coverage[fact]])), `${key} ${row.member}: incomplete facts`);
      }
    }
  }
  assert.ok(counts.lists >= 100 && counts.rows > 0 && counts.incomplete > 0 && counts.latest > 0, JSON.stringify(counts));
});

test("values hold each allowed-values list once, every values key a form or condition names resolves to a list, and forms never carry values inline", corpusSweep, () => {
  let named = 0;
  for (const { id, view: first, listed } of firstPlans) {
    for (const view of [first, listed]) {
      const values = view.values ?? {};
      const used = valueKeysIn(view);
      named += used.length;
      assert.ok(used.every((key) => Array.isArray(values[key])), `${id}: a values key resolves`);
      assert.deepEqual(Object.keys(values).filter((key) => !used.includes(key)), [], `${id}: a values list no one names`);
      assert.equal(new Set(Object.values(values).map(canonical)).size, Object.keys(values).length, `${id}: a values list held twice`);
      assert.ok(Object.values(view.forms ?? {}).every((form) => form.values === undefined || typeof form.values === "string"), `${id}: inline values`);
    }
  }
  assert.ok(named > 0);
});

test("no plan names condition forms or repeats their texts: a shown list holds only its conditions and child lists", corpusSweep, async () => {
  assert.ok(firstPlans.some(({ listed: view }) => Object.keys(view.lists ?? {}).length > 0));
  for (const { id, listed: view } of firstPlans) {
    assert.equal(view.condition_forms, undefined, id);
    for (const [key, list] of Object.entries(view.lists ?? {})) {
      assert.deepEqual(Object.keys(list).filter((field) => !["conditions", "child_lists"].includes(field)), [], `${id} ${key}`);
      assert.doesNotMatch(JSON.stringify(list), /"says"/u, `${id} ${key}`);
    }
  }
});

test("a run stopped on a first plan's questions shows the same list catalog as the plan, so the expand check above holds for run views too", corpusSweep, async () => {
  let shownLists = 0;
  for (const { id, request, listed: view } of firstPlans) {
    const asked = offeredLists(view);
    if (!asked.size) continue;
    const parsed = parsePlanRequest(request);
    const plan = await buildPlan(api.planning, parsed);
    const forms = new ReplyForms();
    const shown = runCatalogView({ plan, questions: plan.questions }, forms);
    const sets = forms.toJson();
    assert.deepEqual(Object.keys(shown.lists).sort(), [...asked].sort(), id);
    for (const key of asked) {
      shownLists += 1;
      assert.deepEqual(conditionRows(shown.lists[key], sets), conditionRows(view.lists[key], view), `${id} ${key}`);
      assert.deepEqual(childRows(shown.lists[key]), childRows(view.lists[key]), `${id} ${key}`);
    }
    assert.deepEqual(Object.keys(shown), ["lists"], id);
  }
  assert.ok(shownLists > 0);
});

test("every form key in a first plan resolves within the reply: question rows, optional rows and branch members name a key in forms, and identical forms share one key", corpusSweep, () => {
  let shared = 0;
  for (const { id, view, listed } of firstPlans) {
    for (const shownPlan of [view, listed]) {
      const forms = shownPlan.forms ?? {};
      const keys = formKeysIn(shownPlan);
      assert.ok(keys.every((key) => forms[key] !== undefined), `${id}: a form key resolves`);
      assert.equal(new Set(Object.values(forms).map(canonical)).size, Object.keys(forms).length, `${id}: a form held twice`);
      shared += keys.length - new Set(keys).size;
    }
  }
  assert.ok(shared > 0);
});
