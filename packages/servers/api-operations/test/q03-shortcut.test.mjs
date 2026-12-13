import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { operationHandlers } from "../dist/src/server/operations.js";
import { corpusRuntime, json, signal } from "./support/corpus.mjs";
import { settledRun } from "./support/runs.mjs";
import { inputEntries, memberFormsOf, optionalEntries, stepEntries } from "./support/plan-groups.mjs";
import { buildPlan, parsePlanRequest } from "../dist/src/planning/index.js";
import { joinParts } from "../dist/src/runs/joined-parts.js";
import { createRunFactory } from "../dist/src/runs/run-creation.js";
import { runCatalogView } from "../dist/src/runs/view.js";
import { compactItems } from "../dist/src/server/compact.js";

const crmWorkspace = "aaaaaaaa-0000-4000-8000-000000000001";
const erpWorkspace = "aaaaaaaa-0000-4000-8000-000000000002";
const crmLakehouse = "bbbbbbbb-0000-4000-8000-000000000001";
const erpLakehouse = "bbbbbbbb-0000-4000-8000-000000000002";
const goal = { operations: ["fabric/378"] };
const targetPath = "g1/body:target.oneLake.path";
const planningTexts = JSON.parse(await readFile(new URL("../config/planning/texts.json", import.meta.url), "utf8"));
const searchResult = JSON.parse(await readFile(new URL("../config/server/result.json", import.meta.url), "utf8"));
const answers = {
  "g1/path_parameters:workspaceId": { match: { displayName: "CRM Data Products [Dev]" } },
  "g1/path_parameters:itemId": { match: { displayName: "CRM_Silver" } },
  "g1/body:path": { value: "Tables/dbo" },
  "g1/body:name": { value: "customer" },
  "g1/body:target.oneLake.workspaceId": { match: { displayName: "ERP Data Products [Dev]" } },
  "g1/body:target.oneLake.itemId": { match: { displayName: "ERP_Silver" } },
  "g1/body:target.oneLake.path": { match: { name: "customer", schema_name: "dbo" } },
};

const filesKey = "onelake/72 response:paths[]";
const lakehouses = { [crmWorkspace]: [{ id: crmLakehouse, displayName: "CRM_Silver", type: "Lakehouse", properties: { oneLakeTablesPath: "https://onelake/Tables", defaultSchema: "dbo" } }] };
const { "g1/body:path": _path, ...unstated } = answers;

function service(calls, held = lakehouses) {
  return async (address, init) => {
    const url = new URL(String(address));
    const method = init?.method ?? "GET";
    calls.push({ method, host: url.host, path: url.pathname, query: Object.fromEntries(url.searchParams), body: init?.body === undefined ? undefined : JSON.parse(typeof init.body === "string" ? init.body : Buffer.from(init.body).toString("utf8")) });
    if (method !== "GET") return json({ name: "customer", path: "Tables/dbo", target: { oneLake: { workspaceId: erpWorkspace, itemId: erpLakehouse, path: "Tables/dbo/customer" } } }, 201);
    if (url.pathname === "/v1/workspaces") return json({ value: [{ id: crmWorkspace, displayName: "CRM Data Products [Dev]" }, { id: erpWorkspace, displayName: "ERP Data Products [Dev]" }] });
    if (url.pathname === `/v1/workspaces/${crmWorkspace}/items`) return json({ value: [{ id: crmLakehouse, displayName: "CRM_Silver", type: "Lakehouse" }] });
    if (url.pathname === `/v1/workspaces/${erpWorkspace}/items`) return json({ value: [{ id: erpLakehouse, displayName: "ERP_Silver", type: "Lakehouse" }] });
    if (url.pathname.endsWith("/lakehouses")) return json({ value: held[url.pathname.split("/")[3]] ?? [] });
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

test("question 03's first plan carries the target's list forms in the unanswered choice, and no awaiting_choice rows the choice already lists", async (t) => {
  const runtime = await corpusRuntime(t, service([]));
  const made = await operationHandlers.operation_plan(runtime, { goal }, signal);
  const choice = made.questions.find((question) => question.kind === "choice");
  const [oneLake, ...others] = choice.answer_forms.branch;
  const members = ["body:target.oneLake.itemId", "body:target.oneLake.workspaceId", targetPath.slice("g1/".length)];
  assert.deepEqual(Object.keys(oneLake.member_forms), members);
  const forms = oneLake.member_forms[targetPath.slice("g1/".length)].answer_forms;
  assert.deepEqual(Object.keys(forms.match_by_list).map((key) => key.split(" ")[0]), ["onelake/64", "onelake/72"]);
  assert.ok(forms.match_by_list[Object.keys(forms.match_by_list)[0]].includes("schema_name"));
  assert.equal(forms.value, true);
  assert.ok(others.every((branch) => Object.keys(branch.member_forms ?? {}).every((member) => branch.members.includes(member) && !(branch.optional ?? []).includes(member))));
  assert.deepEqual(oneLake.optional, ["body:target.oneLake.connectionId"]);
  assert.ok([oneLake, ...others].every((branch) => branch.required === undefined));
  const chosen = await operationHandlers.operation_plan(runtime, { goal, answers: { "g1/choice:body:target": { branch: "oneLake" } } }, signal);
  for (const member of members) {
    const own = chosen.questions.find((question) => question.ref === `g1/${member}`);
    const shown = memberFormsOf(made, choice, member);
    assert.deepEqual(shown.answer_forms, own.answer_forms, member);
    if (shown.ask !== undefined) assert.equal(shown.ask, own.ask, member);
  }
  const rows = made.inputs.flatMap((group) => group.inputs);
  assert.equal(rows.some((row) => row.state === "awaiting_choice"), false);
  assert.equal(chosen.inputs.flatMap((group) => group.inputs).some((row) => row.state === "not_chosen"), false);
  assert.equal(made.named_records.says, planningTexts.named_records_says);
  assert.equal(made.questions.some((question) => question.why !== undefined), false);
});

test("question 03's target workspace refers to its own question's forms, and the target lakehouse, which takes only shortcut target types, carries its own", async (t) => {
  const runtime = await corpusRuntime(t, service([]));
  const made = await operationHandlers.operation_plan(runtime, { goal }, signal);
  const { member_forms: forms } = made.questions.find((question) => question.kind === "choice").answer_forms.branch[0];
  assert.deepEqual(forms["body:target.oneLake.workspaceId"], { answer_forms_as: "g1/path_parameters:workspaceId", answer_forms: { same_as: ["g1/path_parameters:workspaceId"] } });
  const destination = made.questions.find((question) => question.ref === "g1/path_parameters:itemId").answer_forms;
  const target = forms["body:target.oneLake.itemId"];
  assert.equal(target.answer_forms_as, undefined);
  assert.deepEqual(target.answer_forms.same_as, ["g1/path_parameters:itemId"]);
  assert.deepEqual(target.answer_forms.narrow_by, destination.narrow_by);
  const [takes] = target.answer_forms.records_not_taken.says;
  const [refuses] = destination.records_not_taken.says;
  assert.ok(takes.startsWith(planningTexts.records_required[0]) && takes.includes('"Lakehouse"') && !takes.includes('"SQLEndpoint"'), takes);
  assert.ok(refuses.startsWith(planningTexts.records_excluded[0]) && refuses.includes('"SQLEndpoint"') && !refuses.includes('"Lakehouse"'), refuses);
});

test("question 03's branch names its target workspace and lakehouse with match first, as their own questions do, and the target path's lookup ask comes with its forms", async (t) => {
  const runtime = await corpusRuntime(t, service([]));
  const made = await operationHandlers.operation_plan(runtime, { goal }, signal);
  const choice = made.questions.find((question) => question.kind === "choice");
  const formsOf = (member) => memberFormsOf(made, choice, member).answer_forms;
  for (const member of ["body:target.oneLake.workspaceId", "body:target.oneLake.itemId"]) {
    assert.equal(Object.keys(formsOf(member))[0], "match", member);
    assert.deepEqual(formsOf(member).match, ["displayName"], member);
    assert.equal(formsOf(member).set.conditions_in, member.endsWith("workspaceId") ? "fabric/106" : "fabric/343");
  }
  assert.ok(formsOf("body:target.oneLake.itemId").narrow_by.some((entry) => entry.member === "type" && entry.values.includes("Lakehouse")));
  const path = choice.answer_forms.branch[0].member_forms[targetPath.slice("g1/".length)];
  assert.deepEqual(Object.keys(path.answer_forms).slice(0, 2), ["match_by_list", "value"]);
  assert.match(path.ask, /match_by_list/u);
  assert.ok(path.ask.startsWith(planningTexts.any_of_lookup_ask[0]));
});

test("question 03's first plan leaves lists out, and each set form says how to see them", async (t) => {
  const runtime = await corpusRuntime(t, service([]));
  const made = await operationHandlers.operation_plan(runtime, { goal }, signal);
  assert.equal(made.lists, undefined);
  assert.equal(made.condition_forms, undefined);
  const workspace = made.questions.find((question) => question.ref === "g1/path_parameters:workspaceId");
  assert.deepEqual(workspace.answer_forms.set, { conditions_in: "fabric/106" });
  assert.equal(made.named_records.set, planningTexts.set_lists_says.join(JSON.stringify({ lists: true })));
  assert.equal(made.named_records.match_also, planningTexts.match_also_says);
  assert.equal(JSON.stringify(made.questions).includes(planningTexts.match_also_says), false);
  const listed = await operationHandlers.operation_plan(runtime, { goal, lists: true }, signal);
  assert.deepEqual(Object.keys(listed.lists).sort(), ["fabric/106", "fabric/15", "fabric/343"]);
  assert.deepEqual(listed.condition_forms.says, planningTexts.condition_forms_says);
  assert.deepEqual(listed.questions.find((question) => question.ref === workspace.ref).answer_forms.set, { conditions_in: "fabric/106" });
  assert.equal(listed.named_records.set, undefined);
  for (const field of ["plan_sha256", "inputs", "runnable", "blocked", "steps"]) assert.deepEqual(listed[field], made[field], field);
});

test("a set answer on a list shows that list while another question still reads it, and no other list", async (t) => {
  const runtime = await corpusRuntime(t, service([]));
  const made = await operationHandlers.operation_plan(runtime, { goal, answers: { "g1/path_parameters:workspaceId": { set: { where: { displayName: { starts_with: "CRM" } } } }, "g1/choice:body:target": { branch: "oneLake" } } }, signal);
  assert.ok(made.questions.some((question) => question.ref === "g1/body:target.oneLake.workspaceId"));
  assert.ok(made.questions.some((question) => question.ref === "g1/path_parameters:itemId"));
  assert.deepEqual(Object.keys(made.lists), ["fabric/106"]);
  assert.ok(made.lists["fabric/106"].conditions.some((condition) => condition.member === "displayName"));
});

test("operation_plan takes lists only as a boolean", async (t) => {
  const runtime = await corpusRuntime(t, service([]));
  await assert.rejects(operationHandlers.operation_plan(runtime, { goal, lists: "yes" }, signal), (error) => error.code === "plan_request_invalid" && /lists/u.test(error.message));
  assert.equal((await operationHandlers.operation_plan(runtime, { goal, lists: false }, signal)).lists, undefined);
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

async function defaultedRun(t, held, given = unstated) {
  const calls = [];
  const runtime = await corpusRuntime(t, service(calls, held));
  let view = await settledRun(runtime, { goal, answers: given }, signal);
  return { calls, view, runtime };
}

test("question 03 left without a folder defaults it from the destination lakehouse's defaultSchema, reading the lakehouses list once and picking nothing", async (t) => {
  const runtime = await corpusRuntime(t, service([]));
  const made = await operationHandlers.operation_plan(runtime, { goal, answers: unstated }, signal);
  assert.equal(made.runnable, true, JSON.stringify([made.questions, made.blocked]));
  const row = made.inputs.flatMap((group) => group.inputs).find((entry) => entry.member === "body:path");
  assert.equal(row.state, "defaulted");
  assert.deepEqual(made.defaulted.inputs, [{ ref: "g1/body:path", list: "/v1/workspaces/{workspaceId}/lakehouses (fabric/410)", identity_from: "g1/path_parameters:itemId", parts: [{ literal: "Tables" }, { field: "properties.defaultSchema", optional: true }], separator: "/" }]);
  assert.equal(made.defaulted.says, planningTexts.defaulted_says);
  assert.deepEqual(stepEntries(made).filter((step) => step.role === "lookup").map((step) => step.operation).sort(), ["fabric/106", "fabric/106", "fabric/343", "fabric/343", "fabric/410", "onelake/64"]);
  const { calls, view: first } = await defaultedRun(t, lakehouses);
  assert.equal(first.status, "needs_confirmation", JSON.stringify(first.stop ?? first.questions ?? null));
  assert.deepEqual(first.confirmation.defaulted.inputs, [{ ref: "g1/body:path", value: "Tables/dbo", list: "/v1/workspaces/{workspaceId}/lakehouses (fabric/410)", record: "CRM_Silver" }]);
  assert.equal(first.confirmation.targets.some((target) => target.for === "g1/body:path"), false);
  const reads = calls.map((call) => call.path);
  assert.equal(reads.filter((path) => path === "/v1/workspaces").length, 1);
  assert.equal(reads.filter((path) => path.endsWith("/items")).length, 2);
  assert.equal(reads.filter((path) => path.endsWith("/unity-catalog/tables")).length, 1);
  assert.deepEqual(reads.filter((path) => path.endsWith("/lakehouses")), [`/v1/workspaces/${crmWorkspace}/lakehouses`]);
  assert.equal(calls.length, 5);
});

test("question 03's defaulted folder is sent as Tables/dbo after confirmation, and is Tables for a lakehouse without schemas", async (t) => {
  for (const [schema, sent] of [["dbo", "Tables/dbo"], [undefined, "Tables"]]) {
    const held = { [crmWorkspace]: [{ ...lakehouses[crmWorkspace][0], properties: schema === undefined ? { oneLakeTablesPath: "https://onelake/Tables" } : { defaultSchema: schema } }] };
    const { calls, view: first, runtime } = await defaultedRun(t, held);
    assert.equal(first.status, "needs_confirmation", JSON.stringify(first.stop ?? first.questions ?? null));
    const view = await settledRun(runtime, { run_id: first.run_id, confirm: first.confirmation.digest }, signal);
    assert.equal(view.status, "completed", JSON.stringify(view.stop ?? null));
    const writes = calls.filter((call) => call.method !== "GET");
    assert.equal(writes.length, 1);
    assert.equal(writes[0].body.path, sent);
    assert.equal(calls.length, 6);
  }
});

test("question 03 asks for the folder when the destination is not in the lakehouses list, with the folder's own question", async (t) => {
  const { view, runtime, calls } = await defaultedRun(t, {});
  assert.equal(view.status, "needs_answer", JSON.stringify(view));
  const [question] = view.questions;
  assert.equal(question.ref, "g1/body:path");
  assert.equal(question.answer_forms.value, true);
  assert.equal(question.answer_forms.form.named, "onelake-item-path");
  assert.match(question.ask, /^No default is filled for g1\/body:path/u);
  const answered = await settledRun(runtime, { run_id: view.run_id, answers: { "g1/body:path": { value: "Tables" } } }, signal);
  assert.equal(answered.status, "needs_confirmation", JSON.stringify(answered.stop ?? answered.questions ?? null));
  assert.equal(answered.confirmation.defaulted, undefined);
  const done = await settledRun(runtime, { run_id: view.run_id, confirm: answered.confirmation.digest }, signal);
  assert.equal(done.status, "completed", JSON.stringify(done.stop ?? null));
  assert.equal(calls.find((call) => call.method !== "GET").body.path, "Tables");
});

test("question 03 asks for the folder when the target path is stated, not matched in the tables list", async (t) => {
  const runtime = await corpusRuntime(t, service([]));
  const made = await operationHandlers.operation_plan(runtime, { goal, answers: { ...unstated, [targetPath]: { value: "Tables/dbo/customer" } } }, signal);
  assert.equal(made.runnable, false);
  assert.equal(made.defaulted, undefined);
  const question = made.questions.find((entry) => entry.ref === "g1/body:path");
  assert.equal(question.answer_forms.value, true);
  assert.equal(question.answer_forms.default, undefined);
  const first = await operationHandlers.operation_plan(runtime, { goal }, signal);
  const pending = first.questions.find((entry) => entry.ref === "g1/body:path");
  assert.equal(pending.answer_forms.default.list, "/v1/workspaces/{workspaceId}/lakehouses (fabric/410)");
  const stated = await operationHandlers.operation_plan(runtime, { goal, answers }, signal);
  assert.equal(stated.defaulted, undefined);
  assert.equal(stated.inputs.flatMap((group) => group.inputs).find((entry) => entry.member === "body:path").state, "stated");
});

test("in a list of shortcuts, each element whose target is a table of the tables list defaults its folder from the one destination lakehouse", async (t) => {
  const element = "g1/body:createShortcutRequests[].";
  const both = (answer) => ({ each: [answer, answer] });
  const given = {
    "g1/path_parameters:workspaceId": answers["g1/path_parameters:workspaceId"], "g1/path_parameters:itemId": answers["g1/path_parameters:itemId"],
    "g1/choice:body:createShortcutRequests[].target": { branch: "oneLake" },
    [`${element}name`]: { value: ["customer", "orders"] },
    [`${element}target.oneLake.workspaceId`]: both(answers["g1/body:target.oneLake.workspaceId"]), [`${element}target.oneLake.itemId`]: both(answers["g1/body:target.oneLake.itemId"]),
    [`${element}target.oneLake.path`]: { each: [answers[targetPath], { match: { name: "orders", schema_name: "dbo" } }] },
  };
  const runtime = await corpusRuntime(t, service([]));
  const bulk = { operations: ["fabric/379"] };
  const made = await operationHandlers.operation_plan(runtime, { goal: bulk, answers: given }, signal);
  assert.equal(made.runnable, true, JSON.stringify([made.questions, made.blocked]));
  const row = made.inputs.flatMap((group) => group.inputs).find((entry) => entry.member === "body:createShortcutRequests[].path");
  assert.equal(row.state, "defaulted");
  assert.deepEqual(row.binding.lookups.map((lookup) => lookup.at), [[0], [1]]);
  assert.equal(stepEntries(made).filter((step) => step.operation === "fabric/410").length, 1);
  const mixedTargets = { ...given, [`${element}target.oneLake.path`]: { each: [answers[targetPath], { value: "Files/raw" }] } };
  const mixed = await operationHandlers.operation_plan(runtime, { goal: bulk, answers: mixedTargets }, signal);
  const asked = mixed.questions.find((question) => question.ref === `${element}path`);
  assert.deepEqual(asked.answer_forms.default.elements, [[0]]);
  assert.equal(asked.answer_forms.default.says, planningTexts.default_elements_says);
  assert.equal(mixed.defaulted, undefined);
  const partly = await operationHandlers.operation_plan(runtime, { goal: bulk, answers: { ...mixedTargets, [`${element}path`]: { value: [null, "Files"] } } }, signal);
  assert.equal(partly.runnable, true, JSON.stringify([partly.questions, partly.blocked]));
  const partRow = partly.inputs.flatMap((group) => group.inputs).find((entry) => entry.member === "body:createShortcutRequests[].path");
  assert.equal(partRow.state, "defaulted");
  assert.deepEqual([partRow.binding.value, partRow.binding.lookups.map((lookup) => lookup.at)], [[null, "Files"], [[0]]]);
  assert.deepEqual(partly.defaulted.inputs.map((entry) => entry.elements), [[[0]]]);
  await assert.rejects(operationHandlers.operation_plan(runtime, { goal: bulk, answers: { ...mixedTargets, [`${element}path`]: { value: ["Tables/dbo", null] } } }, signal), (error) => error.code === "answer_form_invalid" && error.message.includes("[[0]]"));
  const calls = [];
  const tables = service(calls);
  const listed = async (address, init) => new URL(String(address)).pathname.endsWith("/unity-catalog/tables") ? json({ tables: ["customer", "orders"].map((name) => ({ name, catalog_name: erpLakehouse, schema_name: "dbo", table_type: "EXTERNAL", storage_location: `https://onelake.dfs.fabric.microsoft.com/${erpWorkspace}/${erpLakehouse}/Tables/dbo/${name}` })) }) : tables(address, init);
  const first = await settledRun(await corpusRuntime(t, listed), { goal: bulk, answers: given }, signal);
  assert.equal(first.status, "needs_confirmation", JSON.stringify(first.stop ?? first.questions ?? null));
  assert.deepEqual(first.confirmation.defaulted.inputs, [{ ref: `${element}path`, elements: [[0], [1]], value: "Tables/dbo", list: "/v1/workspaces/{workspaceId}/lakehouses (fabric/410)", record: "CRM_Silver" }]);
  assert.equal(calls.filter((call) => call.path.endsWith("/lakehouses")).length, 1);
});

test("in a list of shortcuts, a folder left null where the target is a table is filled by default and sent beside the stated folder", async (t) => {
  const element = "g1/body:createShortcutRequests[].";
  const both = (answer) => ({ each: [answer, answer] });
  const given = {
    "g1/path_parameters:workspaceId": answers["g1/path_parameters:workspaceId"], "g1/path_parameters:itemId": answers["g1/path_parameters:itemId"],
    "g1/choice:body:createShortcutRequests[].target": { branch: "oneLake" },
    [`${element}name`]: { value: ["customer", "raw"] },
    [`${element}target.oneLake.workspaceId`]: both(answers["g1/body:target.oneLake.workspaceId"]), [`${element}target.oneLake.itemId`]: both(answers["g1/body:target.oneLake.itemId"]),
    [`${element}target.oneLake.path`]: { each: [answers[targetPath], { value: "Files/raw" }] },
    [`${element}path`]: { value: [null, "Files"] },
  };
  const calls = [];
  const runtime = await corpusRuntime(t, service(calls));
  const first = await settledRun(runtime, { goal: { operations: ["fabric/379"] }, answers: given }, signal);
  assert.equal(first.status, "needs_confirmation", JSON.stringify(first.stop ?? first.questions ?? null));
  assert.deepEqual(first.confirmation.defaulted.inputs.map((entry) => [entry.ref, entry.elements, entry.value]), [[`${element}path`, [[0]], "Tables/dbo"]]);
  await settledRun(runtime, { run_id: first.run_id, confirm: first.confirmation.digest }, signal);
  const [write] = calls.filter((call) => call.method !== "GET");
  assert.deepEqual(write.body.createShortcutRequests.map((request) => request.path), ["Tables/dbo", "Files"]);
});

test("question 03 over every lakehouse of a workspace defaults each shortcut's folder from its own lakehouse, and the confirmation names each", async (t) => {
  const bronze = "bbbbbbbb-0000-4000-8000-000000000003";
  const both = [{ id: crmLakehouse, displayName: "CRM_Silver", type: "Lakehouse" }, { id: bronze, displayName: "CRM_Bronze", type: "Lakehouse" }];
  const held = { [crmWorkspace]: [{ ...lakehouses[crmWorkspace][0] }, { id: bronze, displayName: "CRM_Bronze", type: "Lakehouse", properties: { oneLakeTablesPath: "https://onelake/Tables" } }] };
  const calls = [];
  const stub = service(calls, held);
  const fetch = async (address, init) => new URL(String(address)).pathname === `/v1/workspaces/${crmWorkspace}/items` ? (calls.push({ method: "GET", path: new URL(String(address)).pathname }), json({ value: both })) : stub(address, init);
  const runtime = await corpusRuntime(t, fetch);
  const given = { ...unstated, "g1/path_parameters:itemId": { set: "all" } };
  const made = await operationHandlers.operation_plan(runtime, { goal, answers: given }, signal);
  assert.equal(made.runnable, true, JSON.stringify([made.questions, made.blocked]));
  const defaultStep = stepEntries(made).find((step) => step.operation === "fabric/410");
  assert.ok(defaultStep.repeat !== undefined, JSON.stringify(defaultStep));
  const first = await settledRun(runtime, { goal, answers: given }, signal);
  assert.equal(first.status, "needs_confirmation", JSON.stringify(first.stop ?? first.questions ?? null));
  assert.deepEqual(first.confirmation.defaulted.inputs.map((entry) => [entry.item, entry.value, entry.record]).sort(), [["CRM_Bronze", "Tables", "CRM_Bronze"], ["CRM_Silver", "Tables/dbo", "CRM_Silver"]]);
  await settledRun(runtime, { run_id: first.run_id, confirm: first.confirmation.digest }, signal);
  const writes = calls.filter((call) => call.method !== "GET");
  assert.deepEqual(writes.map((call) => [call.path.split("/")[5], call.body.path]).sort(), [[crmLakehouse, "Tables/dbo"], [bronze, "Tables"]]);
});

test("question 03 asks for the folder when the target is named in the item's Files list, not its tables list", async (t) => {
  const runtime = await corpusRuntime(t, service([]));
  const named = { ...unstated, [targetPath]: { match: { name: "raw" } } };
  const made = await operationHandlers.operation_plan(runtime, { goal, answers: { ...named, [`${targetPath}/list:`]: { branch: filesKey } } }, signal);
  assert.ok(stepEntries(made).some((step) => step.operation === "onelake/72"));
  assert.equal(made.defaulted, undefined);
  const question = made.questions.find((entry) => entry.ref === "g1/body:path");
  assert.equal(question.answer_forms.value, true);
  assert.equal(question.answer_forms.default, undefined);
});

test("question 03 over a set of the target's tables defaults the folder for each record the set selects", async (t) => {
  const runtime = await corpusRuntime(t, service([]));
  const made = await operationHandlers.operation_plan(runtime, { goal, answers: { ...unstated, [targetPath]: { set: { where: { schema_name: "dbo" } } } } }, signal);
  const row = made.inputs.flatMap((group) => group.inputs).find((entry) => entry.member === "body:path");
  assert.equal(row.state, "defaulted", JSON.stringify([made.questions, made.blocked]));
  assert.equal(made.runnable, true, JSON.stringify([made.questions, made.blocked]));
  const every = { ...unstated, [targetPath]: { set: "all" } };
  const choice = (await operationHandlers.operation_plan(runtime, { goal, answers: every }, signal)).questions.find((question) => question.ref.startsWith(`${targetPath}/list:`));
  const files = choice.answer_forms.branch.find((branch) => branch.value.startsWith("onelake/72"));
  const listed = await operationHandlers.operation_plan(runtime, { goal, answers: { ...every, [choice.ref]: { branch: files.value } } }, signal);
  assert.equal(listed.inputs.flatMap((group) => group.inputs).find((entry) => entry.member === "body:path").state, "unresolved");
  assert.equal(listed.defaulted, undefined);
});

test("default parts join in order, drop an absent optional field with its separator, and stop on a lacking field, a waiting input or an empty join", () => {
  const field = (name, optional) => ({ field: `response:value[].${name}`, ...(optional ? { optional } : {}) });
  const record = { schema: "dbo", blank: "", nested: { a: 1 } };
  const values = { input: (part) => ({ "g1/body:name": "customer", "g1/body:count": 3 })[part], field: (part) => record[part.field.split(".").at(-1)] };
  assert.deepEqual(joinParts("g1/body:path", [{ literal: "Tables" }, field("schema", true), "g1/body:name"], "/", values), { kind: "text", text: "Tables/dbo/customer" });
  assert.deepEqual(joinParts("g1/body:path", [field("missing", true), { literal: "Tables" }, "g1/body:count"], "/", values), { kind: "text", text: "Tables/3" });
  assert.deepEqual(joinParts("g1/body:path", [{ literal: "Tables" }, field("blank", true)], "/", values), { kind: "text", text: "Tables" });
  assert.deepEqual(joinParts("g1/body:path", [{ literal: "Tables" }, field("missing")], "/", values), { kind: "lacks", fields: [field("missing")] });
  assert.deepEqual(joinParts("g1/body:path", [field("missing", true), field("blank", true)], "/", values), { kind: "lacks", fields: [field("missing", true), field("blank", true)] });
  assert.deepEqual(joinParts("g1/body:path", [{ literal: "Tables" }, "g1/body:other"], "/", values), { kind: "waiting" });
  assert.throws(() => joinParts("g1/body:path", [{ literal: "Tables" }, field("nested")], "/", values), (error) => error.reason === "joined_part_not_scalar");
});

test("question 03's first plan gives the connection entries' forms once, and each later entry points to the first", async (t) => {
  const runtime = await corpusRuntime(t, service([]));
  const made = await operationHandlers.operation_plan(runtime, { goal }, signal);
  const branches = made.questions.find((question) => question.kind === "choice").answer_forms.branch;
  const entries = branches.flatMap((branch) => Object.entries(branch.member_forms ?? {}).filter(([member]) => member.endsWith(".connectionId")).map(([member, entry]) => ({ branch: branch.value ?? branch.name, member, entry })));
  const [first, ...later] = entries;
  assert.equal(first.member, "body:target.amazonS3.connectionId");
  assert.ok(later.length >= 6, JSON.stringify(entries.map((entry) => entry.member)));
  assert.ok(first.entry.answer_forms !== undefined);
  for (const { member, entry } of later) assert.deepEqual(Object.keys(entry), ["answer_forms_as"], member);
  for (const { entry } of later) assert.equal(entry.answer_forms_as, first.member);
  const chosen = await operationHandlers.operation_plan(runtime, { goal, answers: { "g1/choice:body:target": { branch: first.branch } } }, signal);
  const own = chosen.questions.find((question) => question.ref === `g1/${first.member}`);
  assert.deepEqual(first.entry, { ask: own.ask, answer_forms: own.answer_forms });
});

test("a search whose writes take names or need other operations' records says to plan them before any lookup, and reads say nothing, even one that needs an ID", async (t) => {
  const runtime = await corpusRuntime(t, service([]));
  const found = await operationHandlers.operation_search(runtime, { method: "POST", path: "/v1/workspaces/{}/items/{}/shortcuts" }, signal);
  assert.ok(found.items.some((item) => item.id === "fabric/378" && item.effect === "write" && item.by_name !== undefined));
  assert.equal(found[searchResult.plan_first.key], searchResult.plan_first.says);
  assert.equal(compactItems(found)[searchResult.plan_first.key], searchResult.plan_first.says);
  const plain = await operationHandlers.operation_search(runtime, { method: "GET", path: "/v1/workspaces" }, signal);
  assert.ok(plain.items.length > 0);
  assert.equal(Object.hasOwn(plain, searchResult.plan_first.key), false);
  const read = await operationHandlers.operation_search(runtime, { method: "GET", path: "/v1/workspaces/{}/items" }, signal);
  assert.ok(read.items.length > 0 && read.items.every((item) => item.effect === "read" && item.sources !== undefined), JSON.stringify(read.items));
  assert.equal(Object.hasOwn(read, searchResult.plan_first.key), false);
});

test("a run's own plans show every list a set may use, the branch entries' lists among them, and no pointer to lists", async (t) => {
  const runtime = await corpusRuntime(t, service([]));
  const { plan, request } = await createRunFactory({ corpus: runtime.planning }).plan({ goal });
  assert.equal(plan.runnable, false);
  assert.equal(request.lists, true);
  assert.equal(JSON.stringify(plan.questions).includes(planningTexts.set_lists_says[0]), false);
  const view = runCatalogView({ plan, questions: [...plan.questions], request });
  assert.deepEqual(Object.keys(view.lists).sort(), ["fabric/106", "fabric/15", "fabric/343"]);
  assert.deepEqual(view.named_records, { says: planningTexts.named_records_says, match_also: planningTexts.match_also_says });
});

test("a reply points to lists once, and only while a set form offers a list it does not show", async (t) => {
  const runtime = await corpusRuntime(t, service([]));
  const answers = { "g1/path_parameters:workspaceId": { set: { where: { displayName: { starts_with: "CRM" } } } }, "g1/choice:body:target": { branch: "oneLake" } };
  const made = await operationHandlers.operation_plan(runtime, { goal, answers }, signal);
  assert.deepEqual(made.questions.find((question) => question.ref === "g1/body:target.oneLake.workspaceId").answer_forms.set, { conditions_in: "fabric/106" });
  assert.equal(made.named_records.set, planningTexts.set_lists_says.join(JSON.stringify({ lists: true })));
  const items = { ...answers, "g1/path_parameters:itemId": { set: { where: { type: "Lakehouse" } } } };
  const shown = await operationHandlers.operation_plan(runtime, { goal, answers: items }, signal);
  assert.ok(shown.questions.some((question) => question.answer_forms.set !== undefined));
  assert.equal(shown.named_records.set, undefined);
});

test("a connection's two gateway inputs show, before the branch is chosen, the same forms their own questions show after", async (t) => {
  const runtime = await corpusRuntime(t, service([]));
  const connection = { operations: ["fabric/16"] };
  const made = await operationHandlers.operation_plan(runtime, { goal: connection }, signal);
  const choice = made.questions.find((question) => question.ref === "g1/choice:body:");
  const members = ["body:gatewayId", "body:credentialDetails.credentials.values[].gatewayId"];
  assert.deepEqual(memberFormsOf(made, choice, members[1]).answer_forms.same_as, ["g1/body:gatewayId"]);
  const chosen = await operationHandlers.operation_plan(runtime, { goal: connection, answers: { "g1/choice:body:": { branch: "OnPremisesGateway" } } }, signal);
  for (const member of members) {
    const own = chosen.questions.find((question) => question.ref === `g1/${member}`);
    const shown = memberFormsOf(made, choice, member);
    assert.deepEqual(shown.answer_forms, own.answer_forms, member);
    if (shown.ask !== undefined) assert.equal(shown.ask, own.ask, member);
  }
});

const schemas = ["dbo", "sales", "staging"];
const bareName = { ...unstated, [targetPath]: { match: { name: "customer" } } };
const tableRecord = (schema, name = "customer") => ({ name, catalog_name: erpLakehouse, schema_name: schema, table_type: "EXTERNAL", storage_location: `https://onelake.dfs.fabric.microsoft.com/${erpWorkspace}/${erpLakehouse}/Tables/${schema}/${name}` });

function searching(calls, { tables = { dbo: ["Customer"] }, files = [], folders = [], names = schemas, shortcuts = [] } = {}) {
  const stub = service(calls);
  return async (address, init) => {
    const url = new URL(String(address));
    const method = init?.method ?? "GET";
    if (method === "GET" && url.pathname.endsWith("/unity-catalog/schemas")) {
      calls.push({ method, host: url.host, path: url.pathname, query: Object.fromEntries(url.searchParams) });
      return json({ schemas: names.map((name) => ({ name, catalog_name: erpLakehouse, full_name: `${erpLakehouse}.${name}` })) });
    }
    if (method === "GET" && url.pathname.endsWith("/unity-catalog/tables")) {
      calls.push({ method, host: url.host, path: url.pathname, query: Object.fromEntries(url.searchParams) });
      return json({ tables: (tables[url.searchParams.get("schema_name")] ?? []).map((name) => tableRecord(url.searchParams.get("schema_name"), name)) });
    }
    if (method === "GET" && url.host === "api.onelake.fabric.microsoft.com") {
      calls.push({ method, host: url.host, path: url.pathname, query: Object.fromEntries(url.searchParams) });
      return json({ paths: [...files.map((name) => ({ name: `${erpLakehouse}/${name}`, isDirectory: "false", contentLength: "1" })), ...folders.map((name) => ({ name: `${erpLakehouse}/${name}`, isDirectory: "true", contentLength: "0" }))] });
    }
    if (method === "GET" && url.pathname.endsWith("/shortcuts")) {
      calls.push({ method, host: url.host, path: url.pathname, query: Object.fromEntries(url.searchParams) });
      return json({ value: shortcuts });
    }
    return stub(address, init);
  };
}

const readsOf = (calls) => calls.filter((call) => call.method === "GET");
const tableReads = (calls) => calls.filter((call) => call.path.endsWith("/unity-catalog/tables"));
const readSequence = (calls) => readsOf(calls).map((call) => {
  if (call.path === "/v1/workspaces") return "fabric/106";
  if (call.path.endsWith("/items")) return "fabric/343";
  if (call.path.endsWith("/lakehouses")) return "fabric/410";
  if (call.path.endsWith("/shortcuts")) return "fabric/377";
  if (call.path.endsWith("/unity-catalog/schemas")) return "onelake/62";
  if (call.path.endsWith("/unity-catalog/tables")) return `onelake/64 ${call.query.schema_name}`;
  return call.host === "api.onelake.fabric.microsoft.com" ? "onelake/72" : call.path;
});

test("question 03 with the target table named alone plans with no question: the plan shows the path searched in the tables list for each schema and in the Files list", async (t) => {
  const runtime = await corpusRuntime(t, service([]));
  const made = await operationHandlers.operation_plan(runtime, { goal, answers: bareName }, signal);
  assert.equal(made.runnable, true, JSON.stringify([made.questions, made.blocked]));
  assert.deepEqual(made.questions, []);
  const steps = stepEntries(made);
  assert.deepEqual(steps.filter((step) => step.role === "lookup").map((step) => step.operation).sort(), ["fabric/106", "fabric/106", "fabric/343", "fabric/343", "fabric/410", "onelake/64", "onelake/72"]);
  assert.deepEqual(steps.filter((step) => step.role === "search").map((step) => [step.step, step.operation]), [["g1/body:target.oneLake.path/query_parameters:schema_name", "onelake/62"]]);
  const [entry] = made.searched.inputs;
  assert.equal(made.searched.says, planningTexts.searched_says);
  assert.equal(entry.ref, targetPath);
  assert.deepEqual(entry.lists.map((list) => list.split(" (")[1]), ["onelake/64)", "onelake/72)"]);
  assert.deepEqual(entry.for_each.map((each) => [each.list.split(" (")[1], each.record_of.split(" (")[1], each.input]), [["onelake/64)", "onelake/62)", "g1/body:target.oneLake.path/query_parameters:schema_name"]]);
  assert.deepEqual(entry.for_each.map((each) => each.first), [planningTexts.searched_first.map((part, index) => part + (["schema_name", JSON.stringify("dbo")][index] ?? "")).join("")]);
  const row = made.inputs.flatMap((group) => group.inputs).find((input) => input.member === "body:path");
  assert.equal(row.state, "defaulted");
});

test("question 03 with the target table named alone, in dbo and in history, reads dbo's tables first and takes the dbo table: no schemas list, no other schema, no pick", async (t) => {
  const calls = [];
  const runtime = await corpusRuntime(t, searching(calls, { tables: { dbo: ["Customer"], history: ["Customer"] }, names: ["dbo", "history"] }));
  const first = await settledRun(runtime, { goal, answers: { ...unstated, [targetPath]: { match: { name: "customer" } } } }, signal);
  assert.equal(first.status, "needs_confirmation", JSON.stringify(first.stop ?? first.questions ?? null));
  assert.deepEqual(readSequence(calls), ["fabric/106", "fabric/343", "fabric/343", "onelake/64 dbo", "onelake/72", "fabric/410"]);
  assert.deepEqual(first.confirmation.defaulted.inputs.map((input) => [input.ref, input.value]), [["g1/body:path", "Tables/dbo"]]);
  const targets = first.confirmation.targets.filter((entry) => entry.for === targetPath);
  assert.deepEqual(targets.map((target) => [target.id, target.chosen]), [["Tables/dbo/Customer", undefined]]);
  const done = await settledRun(runtime, { run_id: first.run_id, confirm: first.confirmation.digest }, signal);
  assert.equal(done.status, "completed", JSON.stringify(done.stop ?? null));
  const writes = calls.filter((call) => call.method !== "GET");
  assert.equal(writes.length, 1);
  assert.equal(writes[0].body.path, "Tables/dbo");
  assert.deepEqual(writes[0].body.target, { oneLake: { workspaceId: erpWorkspace, itemId: erpLakehouse, path: "Tables/dbo/Customer" } });
});

test("question 03 with the target table named alone and absent from dbo reads dbo, then the schemas list, then each other schema, and takes the one fit", async (t) => {
  const calls = [];
  const runtime = await corpusRuntime(t, searching(calls, { tables: { dbo: ["orders"], sales: ["customer"] } }));
  const first = await settledRun(runtime, { goal, answers: bareName }, signal);
  assert.equal(first.status, "needs_confirmation", JSON.stringify(first.stop ?? first.questions ?? null));
  assert.deepEqual(readSequence(calls).filter((read) => read.startsWith("onelake/6")), ["onelake/64 dbo", "onelake/62", "onelake/64 sales", "onelake/64 staging"]);
  assert.equal(readSequence(calls).filter((read) => read === "onelake/72").length, 1);
  assert.equal(first.confirmation.targets.find((entry) => entry.for === targetPath).id, "Tables/sales/customer");
});

test("a shortcut list filtered by a target table named alone keeps the shortcut to the dbo table, reading only dbo's tables, whether the target item comes from each shortcut or is given", async (t) => {
  const shortcutTo = (name, schema) => ({ name, path: "Tables", target: { type: "OneLake", oneLake: { workspaceId: erpWorkspace, itemId: erpLakehouse, path: `Tables/${schema}/customer` } } });
  const targets = {
    named: { "target.oneLake.workspaceId": { match: { displayName: "ERP Data Products [Dev]" } }, "target.oneLake.itemId": { match: { displayName: "ERP_Silver" } } },
    given: { "target.oneLake.workspaceId": erpWorkspace, "target.oneLake.itemId": erpLakehouse },
  };
  for (const [form, target] of Object.entries(targets)) {
    const calls = [];
    const runtime = await corpusRuntime(t, searching(calls, { tables: { dbo: ["customer"], sales: ["customer"] }, shortcuts: [shortcutTo("in_dbo", "dbo"), shortcutTo("in_sales", "sales")] }));
    const request = {
      goal: { operations: ["fabric/377"] },
      answers: { "g1/path_parameters:workspaceId": { id: crmWorkspace }, "g1/path_parameters:itemId": { id: crmLakehouse }, "g1/list": { set: { where: { ...target, "target.oneLake.path": { match: { name: "customer" } } } } } },
    };
    const done = await settledRun(runtime, request, signal);
    assert.equal(done.status, "completed", JSON.stringify([form, done.stop ?? done.questions ?? null]));
    assert.deepEqual(done.result.records.map((record) => record.name), ["in_dbo"], form);
    assert.deepEqual(readSequence(calls).filter((read) => read.startsWith("onelake/6")), ["onelake/64 dbo"], form);
  }
});

test("question 03 with the target table named alone gives candidates when the name fits in two schemas other than dbo, and a picked one is sent", async (t) => {
  const calls = [];
  const runtime = await corpusRuntime(t, searching(calls, { tables: { sales: ["customer"], staging: ["customer"] } }));
  const first = await settledRun(runtime, { goal, answers: bareName }, signal);
  assert.equal(first.status, "needs_answer", JSON.stringify(first.stop ?? null));
  const [question] = first.questions;
  assert.equal(question.ref, targetPath);
  assert.deepEqual(question.facts.candidates.map((candidate) => candidate.id), ["Tables/sales/customer", "Tables/staging/customer"]);
  assert.deepEqual(readSequence(calls).filter((read) => read.startsWith("onelake/6")), ["onelake/64 dbo", "onelake/62", "onelake/64 sales", "onelake/64 staging"]);
  const sales = question.facts.candidates.find((candidate) => candidate.id === "Tables/sales/customer");
  const confirming = await settledRun(runtime, { run_id: first.run_id, answers: { [targetPath]: { token: sales.token } } }, signal);
  assert.equal(confirming.status, "needs_confirmation", JSON.stringify(confirming.stop ?? confirming.questions ?? null));
  await settledRun(runtime, { run_id: first.run_id, confirm: confirming.confirmation.digest }, signal);
  assert.equal(calls.find((call) => call.method !== "GET").body.target.oneLake.path, "Tables/sales/customer");
});

test("question 03 with the target named alone gives candidates from both lists when it fits a table and a Files entry, each labelled by its list", async (t) => {
  const calls = [];
  const runtime = await corpusRuntime(t, searching(calls, { files: ["customer"] }));
  const first = await settledRun(runtime, { goal, answers: bareName }, signal);
  assert.equal(first.status, "needs_answer", JSON.stringify(first.stop ?? null));
  const [question] = first.questions;
  assert.equal(question.ref, targetPath);
  assert.deepEqual(question.facts.candidates.map((candidate) => [candidate.id, candidate.list.split(" (")[1]]), [["Tables/dbo/Customer", "onelake/64)"], ["customer", "onelake/72)"]]);
  assert.deepEqual(question.facts.lists.map((list) => list.list.split(" (")[1]), ["onelake/64)", "onelake/72)"]);
  const file = question.facts.candidates.find((candidate) => candidate.list.includes("onelake/72"));
  const answered = await settledRun(runtime, { run_id: first.run_id, answers: { [targetPath]: { token: file.token } } }, signal);
  assert.equal(answered.status, "needs_answer", JSON.stringify(answered.stop ?? null));
  assert.equal(answered.questions[0].ref, "g1/body:path");
});

test("question 03 with the target named alone asks when it fits no list", async (t) => {
  const calls = [];
  const runtime = await corpusRuntime(t, searching(calls, { tables: { dbo: ["orders"] } }));
  const first = await settledRun(runtime, { goal, answers: bareName }, signal);
  assert.equal(first.status, "needs_answer", JSON.stringify(first.stop ?? null));
  assert.equal(first.stop.reason, "no_match");
  const [question] = first.questions;
  assert.equal(question.ref, targetPath);
  assert.equal(question.kind, "person");
  assert.equal(question.answer_forms.value, true);
  assert.equal(question.facts.candidates, undefined);
  assert.equal(calls.some((call) => call.method !== "GET"), false);
});

test("question 03 with the table's schema in the match reads only that schema's tables, as before", async (t) => {
  const calls = [];
  const runtime = await corpusRuntime(t, searching(calls));
  const made = await operationHandlers.operation_plan(runtime, { goal, answers: { ...unstated, [targetPath]: { match: { name: "customer", schema_name: "dbo" } } } }, signal);
  assert.equal(made.searched, undefined);
  assert.equal(stepEntries(made).some((step) => step.role === "search"), false);
  const first = await settledRun(runtime, { goal, answers: { ...unstated, [targetPath]: { match: { name: "customer", schema_name: "dbo" } } } }, signal);
  assert.equal(first.status, "needs_confirmation", JSON.stringify(first.stop ?? first.questions ?? null));
  assert.deepEqual(tableReads(calls).map((call) => call.query.schema_name), ["dbo"]);
  assert.equal(calls.some((call) => call.path.endsWith("/unity-catalog/schemas") || call.host === "api.onelake.fabric.microsoft.com"), false);
});

test("question 03 still takes a branch answer as the person's choice of list, and then searches only the tables list, dbo first", async (t) => {
  const calls = [];
  const runtime = await corpusRuntime(t, searching(calls));
  const answers = { ...bareName, [`${targetPath}/list:`]: { branch: "onelake/64 response:tables[]" } };
  const made = await operationHandlers.operation_plan(runtime, { goal, answers }, signal);
  assert.equal(made.runnable, true, JSON.stringify(made.questions));
  assert.equal(stepEntries(made).some((step) => step.operation === "onelake/72"), false);
  const first = await settledRun(runtime, { goal, answers }, signal);
  assert.equal(first.status, "needs_confirmation", JSON.stringify(first.stop ?? first.questions ?? null));
  assert.equal(calls.some((call) => call.host === "api.onelake.fabric.microsoft.com"), false);
  assert.deepEqual(readSequence(calls).filter((read) => read.startsWith("onelake/6")), ["onelake/64 dbo"]);
});

test("question 03 with the target named alone and found only in the Files list fills no folder by default, and asks for it", async (t) => {
  const calls = [];
  const runtime = await corpusRuntime(t, searching(calls, { tables: {}, files: ["customer"] }));
  const first = await settledRun(runtime, { goal, answers: bareName }, signal);
  assert.equal(first.status, "needs_answer", JSON.stringify(first.stop ?? null));
  assert.equal(first.stop.reason, "default_unavailable");
  const [question] = first.questions;
  assert.equal(question.ref, "g1/body:path");
  assert.match(question.ask, /^No default is filled for g1\/body:path: g1\/body:target\.oneLake\.path was found in the list of onelake\/72/u);
  assert.equal(calls.some((call) => call.method !== "GET"), false);
});

test("question 03 with the target named alone takes a Files folder whose last segment is that name, and asks for the folder rather than defaulting it", async (t) => {
  const calls = [];
  const runtime = await corpusRuntime(t, searching(calls, { tables: {}, folders: ["Files/customer"] }));
  const first = await settledRun(runtime, { goal, answers: bareName }, signal);
  assert.equal(first.status, "needs_answer", JSON.stringify(first.stop ?? null));
  assert.equal(first.stop.reason, "default_unavailable");
  const [question] = first.questions;
  assert.equal(question.ref, "g1/body:path");
  assert.equal(question.answer_forms.default, undefined);
  assert.match(question.ask, /^No default is filled for g1\/body:path: g1\/body:target\.oneLake\.path was found in the list of onelake\/72/u);
  const answered = await settledRun(runtime, { run_id: first.run_id, answers: { "g1/body:path": { value: "Files" } } }, signal);
  assert.equal(answered.status, "needs_confirmation", JSON.stringify(answered.stop ?? answered.questions ?? null));
  const target = answered.confirmation.targets.find((entry) => entry.for === targetPath);
  assert.equal(target.id, "Files/customer");
  assert.equal(answered.confirmation.defaulted, undefined);
  assert.equal(calls.some((call) => call.method !== "GET"), false);
});

test("an unknown ref is refused with the valid refs and the notes their forms need", async (t) => {
  const runtime = await corpusRuntime(t, service([]));
  const refused = await operationHandlers.operation_plan(runtime, { goal, answers: { "g1/nope": { value: "x" } } }, signal).then(() => undefined, (error) => error);
  assert.equal(refused?.code, "answer_ref_unknown");
  assert.ok(refused.details.valid_refs.some((entry) => entry.ref === "g1/path_parameters:workspaceId"));
  assert.deepEqual(refused.details.named_records, { says: planningTexts.named_records_says, match_also: planningTexts.match_also_says, set: planningTexts.set_lists_says.join(JSON.stringify({ lists: true })) });
});

test("a when-present choice not yet open is listed once under optional with its branches and the members that open it, and answering one of them, or its branch, opens it", async (t) => {
  const runtime = await corpusRuntime(t, service([]));
  const request = { goal: { operations: ["fabric/700"] } };
  const members = ["body:itemReference.itemId", "body:itemReference.workspaceId"];
  const choiceRef = "g1/choice:body:itemReference";
  const made = await operationHandlers.operation_plan(runtime, request, signal);
  assert.deepEqual(optionalEntries(made).find((entry) => entry.ref === choiceRef), { ref: choiceRef, kind: "choice", branches: ["ById"], members });
  assert.ok(inputEntries(made).every((row) => !members.includes(row.ref.slice("g1/".length))));
  const built = await buildPlan(runtime.planning, parsePlanRequest(request));
  assert.deepEqual(members.map((member) => built.inputs.find((input) => input.ref === `g1/${member}`)?.state), ["not_chosen", "not_chosen"]);
  const opened = await operationHandlers.operation_plan(runtime, { ...request, answers: { [`g1/${members[0]}`]: { match: { displayName: "Sales" } } } }, signal);
  assert.equal(optionalEntries(opened).some((entry) => entry.ref === choiceRef), false);
  assert.ok(opened.questions.some((question) => question.ref === `g1/${members[1]}`), JSON.stringify(opened.questions.map((question) => question.ref)));
  const branched = await operationHandlers.operation_plan(runtime, { ...request, answers: { [choiceRef]: { branch: "ById" } } }, signal);
  assert.equal(optionalEntries(branched).some((entry) => entry.ref === choiceRef), false);
  assert.ok(members.every((member) => branched.questions.some((question) => question.ref === `g1/${member}`)), JSON.stringify(branched.questions.map((question) => question.ref)));
});

test("a question keeps its why where it is not the one goal's own reason: every question of a two-goal plan has it", async (t) => {
  const runtime = await corpusRuntime(t, service([]));
  const made = await operationHandlers.operation_plan(runtime, { goal: { operations: ["fabric/378", "fabric/378"] } }, signal);
  assert.ok(made.questions.some((question) => question.ref.startsWith("g2/")));
  for (const question of made.questions) assert.match(question.why ?? "", /fabric\/378/u, question.ref);
});
