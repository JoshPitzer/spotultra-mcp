import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { operationHandlers } from "../dist/src/server/operations.js";
import { corpusRuntime, json, signal } from "./support/corpus.mjs";
import { settledRun } from "./support/runs.mjs";
import { stepEntries } from "./support/plan-groups.mjs";

const crmWorkspace = "aaaaaaaa-0000-4000-8000-000000000001";
const erpWorkspace = "aaaaaaaa-0000-4000-8000-000000000002";
const crmLakehouse = "bbbbbbbb-0000-4000-8000-000000000001";
const erpLakehouse = "bbbbbbbb-0000-4000-8000-000000000002";
const goal = { operations: ["fabric/378"] };
const targetPath = "g1/body:target.oneLake.path";
const planningTexts = JSON.parse(await readFile(new URL("../config/planning/texts.json", import.meta.url), "utf8"));
const answers = {
  "g1/path_parameters:workspaceId": { match: { displayName: "CRM Data Products [Dev]" } },
  "g1/path_parameters:itemId": { match: { displayName: "CRM_Silver" } },
  "g1/body:path": { value: "Tables/dbo" },
  "g1/body:name": { value: "customer" },
  "g1/body:target.oneLake.workspaceId": { match: { displayName: "ERP Data Products [Dev]" } },
  "g1/body:target.oneLake.itemId": { match: { displayName: "ERP_Silver" } },
  "g1/body:target.oneLake.path": { match: { name: "customer", schema_name: "dbo" } },
};

function service(calls) {
  return async (address, init) => {
    const url = new URL(String(address));
    const method = init?.method ?? "GET";
    calls.push({ method, host: url.host, path: url.pathname, query: Object.fromEntries(url.searchParams), body: init?.body === undefined ? undefined : JSON.parse(typeof init.body === "string" ? init.body : Buffer.from(init.body).toString("utf8")) });
    if (method !== "GET") return json({ name: "customer", path: "Tables/dbo", target: { oneLake: { workspaceId: erpWorkspace, itemId: erpLakehouse, path: "Tables/dbo/customer" } } }, 201);
    if (url.pathname === "/v1/workspaces") return json({ value: [{ id: crmWorkspace, displayName: "CRM Data Products [Dev]" }, { id: erpWorkspace, displayName: "ERP Data Products [Dev]" }] });
    if (url.pathname === `/v1/workspaces/${crmWorkspace}/items`) return json({ value: [{ id: crmLakehouse, displayName: "CRM_Silver", type: "Lakehouse" }] });
    if (url.pathname === `/v1/workspaces/${erpWorkspace}/items`) return json({ value: [{ id: erpLakehouse, displayName: "ERP_Silver", type: "Lakehouse" }] });
    if (url.pathname.endsWith("/unity-catalog/tables")) return json({ tables: [{ name: "customer", catalog_name: erpLakehouse, schema_name: "dbo", table_type: "EXTERNAL", storage_location: `https://onelake.dfs.fabric.microsoft.com/${erpWorkspace}/${erpLakehouse}/Tables/dbo/customer` }] });
    return json({ error: { code: "NotStubbed" } }, 404);
  };
}

test("question 03 plans from names alone: one lookup of the target's tables list, and no schema list", async (t) => {
  const runtime = await corpusRuntime(t, service([]));
  const made = await operationHandlers.operation_plan(runtime, { goal, answers }, signal);
  assert.equal(made.runnable, true, JSON.stringify([made.questions, made.blocked]));
  const lookups = stepEntries(made).filter((step) => step.role === "lookup");
  assert.deepEqual(lookups.map((step) => step.operation).sort(), ["fabric/106", "fabric/106", "fabric/343", "fabric/343", "onelake/64"]);
});

test("question 03 runs with the fewest calls: one tables read, no schema read, no pick, then the shortcut", async (t) => {
  const calls = [];
  const runtime = await corpusRuntime(t, service(calls));
  let view = await settledRun(runtime, { goal, answers }, signal);
  assert.equal(view.status, "needs_confirmation", JSON.stringify(view.stop ?? view.questions ?? null));
  view = await settledRun(runtime, { run_id: view.run_id, confirm: view.confirmation.digest }, signal);
  assert.equal(view.status, "completed", JSON.stringify(view.stop ?? null));
  const tables = calls.filter((call) => call.path.endsWith("/unity-catalog/tables"));
  assert.equal(tables.length, 1);
  assert.deepEqual([tables[0].path, tables[0].query.catalog_name, tables[0].query.schema_name], [`/delta/${erpWorkspace}/${erpLakehouse}/api/2.1/unity-catalog/tables`, erpLakehouse, "dbo"]);
  assert.equal(calls.some((call) => call.path.endsWith("/unity-catalog/schemas")), false);
  const writes = calls.filter((call) => call.method !== "GET");
  assert.equal(writes.length, 1);
  assert.equal(writes[0].path, `/v1/workspaces/${crmWorkspace}/items/${crmLakehouse}/shortcuts`);
  assert.equal(writes[0].body.path, "Tables/dbo");
  assert.deepEqual(writes[0].body.target, { oneLake: { workspaceId: erpWorkspace, itemId: erpLakehouse, path: "Tables/dbo/customer" } });
  assert.equal(calls.filter((call) => call.path === "/v1/workspaces").length, 1);
  assert.equal(calls.length, 5);
});

test("question 03's first plan carries the target path's list forms in the unanswered choice, and no awaiting_choice rows the choice already lists", async (t) => {
  const runtime = await corpusRuntime(t, service([]));
  const made = await operationHandlers.operation_plan(runtime, { goal }, signal);
  const choice = made.questions.find((question) => question.kind === "choice");
  const [oneLake, ...others] = choice.answer_forms.branch;
  assert.deepEqual(Object.keys(oneLake.member_forms), ["body:target.oneLake.path"]);
  const forms = oneLake.member_forms["body:target.oneLake.path"];
  assert.deepEqual(Object.keys(forms.match_by_list).map((key) => key.split(" ")[0]), ["onelake/64", "onelake/72"]);
  assert.ok(forms.match_by_list[Object.keys(forms.match_by_list)[0]].includes("schema_name"));
  assert.equal(forms.value, true);
  assert.ok(others.every((branch) => branch.member_forms === undefined));
  const chosen = await operationHandlers.operation_plan(runtime, { goal, answers: { "g1/choice:body:target": { branch: "oneLake" } } }, signal);
  assert.deepEqual(forms, chosen.questions.find((question) => question.ref === targetPath).answer_forms);
  const rows = made.inputs.flatMap((group) => group.inputs);
  assert.equal(rows.some((row) => row.state === "awaiting_choice"), false);
  assert.deepEqual(made.condition_forms.says, planningTexts.condition_forms_says);
  assert.equal(made.condition_forms.texts, undefined);
});

test("a target path stated as a plain value still runs, and the plan and the confirmation list it as unchecked with the match remedy and its lists", async (t) => {
  const stated = { ...answers, [targetPath]: { value: "Tables/dbo/customer" } };
  const runtime = await corpusRuntime(t, service([]));
  const made = await operationHandlers.operation_plan(runtime, { goal, answers: stated }, signal);
  assert.equal(made.runnable, true, JSON.stringify(made.questions));
  assert.equal(made.unchecked.says, planningTexts.unchecked_says);
  assert.deepEqual(made.unchecked.inputs.map((entry) => [entry.ref, entry.value]), [[targetPath, "Tables/dbo/customer"]]);
  const [entry] = made.unchecked.inputs;
  assert.match(entry.remedy, /^To name the record instead of stating the value, answer with match on one of: .*schema_name/u);
  assert.deepEqual(entry.lists.map((list) => list.split(" ")[0]), ["onelake/64", "onelake/72"]);
  const matched = await operationHandlers.operation_plan(runtime, { goal, answers }, signal);
  assert.equal(matched.unchecked, undefined);
  const calls = [];
  const view = await settledRun(await corpusRuntime(t, service(calls)), { goal, answers: stated }, signal);
  assert.equal(view.status, "needs_confirmation", JSON.stringify(view.stop ?? view.questions ?? null));
  assert.deepEqual(view.confirmation.unchecked, made.unchecked);
  assert.equal(calls.some((call) => call.path.endsWith("/unity-catalog/tables")), false);
});

test("an existing location stated as a value, with no list to read it, is listed as unchecked with the confirm remedy and no lists", async (t) => {
  const runtime = await corpusRuntime(t, service([]));
  const made = await operationHandlers.operation_plan(runtime, { goal, answers: { "g1/choice:body:target": { branch: "amazonS3" }, "g1/body:target.amazonS3.location": { value: "https://bucket.s3.amazonaws.com" } } }, signal);
  assert.deepEqual(made.unchecked.inputs, [{ ref: "g1/body:target.amazonS3.location", value: "https://bucket.s3.amazonaws.com", remedy: planningTexts.unchecked_remedy }]);
});

test("in a list of shortcuts, a target path stated as a value beside one taken from a match is listed as unchecked with only the stated value", async (t) => {
  const element = "g1/body:createShortcutRequests[].";
  const both = (answer) => ({ each: [answer, answer] });
  const listed = (paths) => ({
    "g1/path_parameters:workspaceId": answers["g1/path_parameters:workspaceId"], "g1/path_parameters:itemId": answers["g1/path_parameters:itemId"],
    "g1/choice:body:createShortcutRequests[].target": { branch: "oneLake" },
    [`${element}path`]: { value: ["Tables/dbo", "Files"] }, [`${element}name`]: { value: ["customer", "raw"] },
    [`${element}target.oneLake.workspaceId`]: both(answers["g1/body:target.oneLake.workspaceId"]), [`${element}target.oneLake.itemId`]: both(answers["g1/body:target.oneLake.itemId"]),
    [`${element}target.oneLake.path`]: { each: paths },
  });
  const runtime = await corpusRuntime(t, service([]));
  const plan = (paths) => operationHandlers.operation_plan(runtime, { goal: { operations: ["fabric/379"] }, answers: listed(paths) }, signal);
  const matched = answers[targetPath];
  const mixed = await plan([matched, { value: "Files/raw" }]);
  assert.equal(mixed.runnable, true, JSON.stringify(mixed.questions));
  assert.deepEqual(mixed.unchecked.inputs.map((entry) => [entry.ref, entry.value]), [[`${element}target.oneLake.path`, ["Files/raw"]]]);
  assert.equal((await plan([matched, matched])).unchecked, undefined);
  const replaced = await operationHandlers.operation_plan(runtime, { goal: { operations: ["fabric/379"] }, answers: { ...listed([matched, matched]), [`${element}target.oneLake.path/each:1`]: { value: "Files/raw" } } }, signal);
  assert.equal(replaced.runnable, true, JSON.stringify(replaced.questions));
  assert.deepEqual(replaced.unchecked.inputs.map((entry) => [entry.ref, entry.value]), [[`${element}target.oneLake.path`, ["Files/raw"]]]);
});
