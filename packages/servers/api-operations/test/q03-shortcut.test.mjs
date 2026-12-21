import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { operationHandlers } from "../dist/src/server/operations.js";
import { corpusRuntime, json, signal } from "./support/corpus.mjs";
import { candidateRows, defaultedRows, runQuestions, settledRun, targetRows, writeRows } from "./support/runs.mjs";
import { apiOperationsErrorResult } from "../dist/src/server/errors.js";
import { branchMembersOf, formKeyOf, formOf, inputEntries, narrowValues, optionalEntries, planOf, rowsOf, stepEntries } from "./support/plan-groups.mjs";
import { valueSourceOf } from "./support/generate.mjs";
import { joinParts } from "../dist/src/runs/joined-parts.js";
import { createRunFactory } from "../dist/src/runs/run-creation.js";
import { runCatalogView } from "../dist/src/runs/view.js";
import { ReplyForms } from "../dist/src/planning/reply-tables.js";
import { compactItems } from "../dist/src/server/compact.js";

const crmWorkspace = "aaaaaaaa-0000-4000-8000-000000000001";
const erpWorkspace = "aaaaaaaa-0000-4000-8000-000000000002";
const crmLakehouse = "bbbbbbbb-0000-4000-8000-000000000001";
const erpLakehouse = "bbbbbbbb-0000-4000-8000-000000000002";
const goal = { operations: ["fabric/378"] };
const targetPath = "g1/body:target.oneLake.path";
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

function resolvedForm(reply, ref) {
  const form = formOf(reply, ref);
  if (form === undefined) return undefined;
  const resolved = { ...form };
  if (form.narrow_by !== undefined) resolved.narrow_by = Object.fromEntries(Object.entries(form.narrow_by).map(([member, key]) => [member, reply.values[key]]));
  if (typeof form.values === "string") resolved.values = reply.values[form.values];
  return resolved;
}

function questionRefs(reply) {
  return rowsOf(reply.questions).map((row) => row.ref);
}

function inputRow(plan, member) {
  return inputEntries(plan).find((entry) => entry.ref === `g1/${member}`);
}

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
  const lookups = stepEntries(await planOf(runtime, { goal, answers })).filter((step) => step.role === "lookup");
  assert.deepEqual(lookups.map((step) => step.operation).sort(), ["fabric/106", "fabric/106", "fabric/343", "fabric/343", "onelake/64"]);
});

test("question 03 runs with the fewest calls: one tables read, no schema read, no pick, then the shortcut", async (t) => {
  const calls = [];
  const runtime = await corpusRuntime(t, service(calls));
  let view = await settledRun(runtime, { goal, answers }, signal);
  assert.equal(view.status, "needs_confirmation", JSON.stringify(view.error ?? view.questions ?? null));
  view = await settledRun(runtime, { run_id: view.run_id, confirm: view.confirmation.digest }, signal);
  assert.equal(view.status, "completed", JSON.stringify(view.error ?? null));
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
  const members = ["g1/body:target.oneLake.itemId", "g1/body:target.oneLake.workspaceId", targetPath];
  assert.deepEqual(branchMembersOf(made, "g1/choice:body:target", "oneLake").filter((entry) => entry.form !== undefined).map((entry) => entry.ref), members);
  const forms = formOf(made, targetPath);
  assert.deepEqual(Object.keys(forms.match_by_list).map((key) => key.split(" ")[0]), ["onelake/64", "onelake/72"]);
  assert.ok(forms.match_by_list[Object.keys(forms.match_by_list)[0]].includes("schema_name"));
  assert.equal(forms.value, true);
  const rows = rowsOf(formOf(made, "g1/choice:body:target").branch);
  assert.ok(rows.every((row) => Object.keys(row.forms ?? {}).every((member) => row.members.includes(member) && !(row.optional ?? []).includes(member))));
  assert.deepEqual(rows[0].optional, ["connectionId"]);
  assert.ok(rows.every((row) => row.required === undefined));
  const chosen = await operationHandlers.operation_plan(runtime, { goal, answers: { "g1/choice:body:target": { branch: "oneLake" } } }, signal);
  for (const member of members) {
    assert.ok(questionRefs(chosen).includes(member), member);
    assert.deepEqual(resolvedForm(made, member), resolvedForm(chosen, member), member);
  }
  assert.equal(made.inputs, undefined);
  assert.equal(inputEntries(await planOf(runtime, { goal })).some((row) => row.state === "awaiting_choice"), false);
  assert.equal(inputEntries(await planOf(runtime, { goal, answers: { "g1/choice:body:target": { branch: "oneLake" } } })).some((row) => row.state === "not_chosen"), false);
  assert.equal(made.questions.columns.includes("ask"), false);
});

test("question 03's target workspace shares its own question's form, and the target lakehouse has its own: the destination leaves out the types it does not take, and the target lists only the types it takes", async (t) => {
  const runtime = await corpusRuntime(t, service([]));
  const made = await operationHandlers.operation_plan(runtime, { goal }, signal);
  assert.equal(formKeyOf(made, "g1/body:target.oneLake.workspaceId"), formKeyOf(made, "g1/path_parameters:workspaceId"));
  assert.notEqual(formKeyOf(made, "g1/body:target.oneLake.itemId"), formKeyOf(made, "g1/path_parameters:itemId"));
  const rules = valueSourceOf("fabric/378").members;
  const [required] = rules.find((entry) => entry.member === "body:target.oneLake.itemId").records.requires;
  const [excluded] = rules.find((entry) => entry.member === "path_parameters:itemId").records.excludes;
  const takes = narrowValues(made, formOf(made, "g1/body:target.oneLake.itemId"), "type");
  const refuses = narrowValues(made, formOf(made, "g1/path_parameters:itemId"), "type");
  assert.deepEqual([...takes].sort(), [...required.values].sort());
  assert.ok(refuses.includes("Lakehouse") && !refuses.includes("SQLEndpoint"), JSON.stringify(refuses));
  assert.ok(refuses.every((value) => !excluded.values.includes(value)));
  assert.equal(JSON.stringify(made).includes("records_not_taken"), false);
  assert.equal(JSON.stringify(made).includes("meanings"), false);
});

test("question 03's branch names its target workspace and lakehouse with match first, as their own questions do, and the target path's forms say how to look it up without a template ask", async (t) => {
  const runtime = await corpusRuntime(t, service([]));
  const made = await operationHandlers.operation_plan(runtime, { goal }, signal);
  for (const member of ["g1/body:target.oneLake.workspaceId", "g1/body:target.oneLake.itemId"]) {
    const form = formOf(made, member);
    assert.equal(Object.keys(form)[0], "match", member);
    assert.deepEqual(form.match, ["displayName"], member);
    assert.equal(form.set, member.endsWith("workspaceId") ? "fabric/106" : "fabric/343");
  }
  assert.ok(narrowValues(made, formOf(made, "g1/body:target.oneLake.itemId"), "type").includes("Lakehouse"));
  assert.deepEqual(Object.keys(formOf(made, targetPath)).slice(0, 2), ["match_by_list", "value"]);
  assert.equal(JSON.stringify(made).includes("ask"), false);
});

test("question 03's first plan leaves lists out, and each set form names its list", async (t) => {
  const runtime = await corpusRuntime(t, service([]));
  const made = await operationHandlers.operation_plan(runtime, { goal }, signal);
  assert.equal(made.lists, undefined);
  assert.equal(made.condition_forms, undefined);
  assert.equal(made.named_records, undefined);
  assert.equal(formOf(made, "g1/path_parameters:workspaceId").set, "fabric/106");
  const listed = await operationHandlers.operation_plan(runtime, { goal, lists: true }, signal);
  assert.deepEqual(Object.keys(listed.lists).sort(), ["fabric/106", "fabric/15", "fabric/343"]);
  assert.equal(listed.condition_forms, undefined);
  assert.equal(formOf(listed, "g1/path_parameters:workspaceId").set, "fabric/106");
  for (const field of ["questions", "runnable", "blocked", "optional"]) assert.deepEqual(listed[field], made[field], field);
  const [plain, withLists] = [await planOf(runtime, { goal }), await planOf(runtime, { goal, lists: true })];
  for (const field of ["plan_sha256", "inputs", "runnable", "blocked", "steps"]) assert.deepEqual(withLists[field], plain[field], field);
});

test("a set answer on a list shows that list while another question still reads it, and no other list", async (t) => {
  const runtime = await corpusRuntime(t, service([]));
  const made = await operationHandlers.operation_plan(runtime, { goal, answers: { "g1/path_parameters:workspaceId": { set: { where: { displayName: { starts_with: "CRM" } } } }, "g1/choice:body:target": { branch: "oneLake" } } }, signal);
  assert.ok(questionRefs(made).includes("g1/body:target.oneLake.workspaceId"));
  assert.ok(questionRefs(made).includes("g1/path_parameters:itemId"));
  assert.deepEqual(Object.keys(made.lists), ["fabric/106"]);
  assert.ok(rowsOf(made.lists["fabric/106"].conditions).some((condition) => condition.member === "displayName"));
});

test("operation_plan takes lists only as a boolean", async (t) => {
  const runtime = await corpusRuntime(t, service([]));
  await assert.rejects(operationHandlers.operation_plan(runtime, { goal, lists: "yes" }, signal), (error) => error.code === "plan_request_invalid" && /lists/u.test(error.message));
  assert.equal((await operationHandlers.operation_plan(runtime, { goal, lists: false }, signal)).lists, undefined);
});

test("a target path stated as a plain value still runs, and the plan and the confirmation list it as unchecked with its lists", async (t) => {
  const stated = { ...answers, [targetPath]: { value: "Tables/dbo/customer" } };
  const runtime = await corpusRuntime(t, service([]));
  const made = await operationHandlers.operation_plan(runtime, { goal, answers: stated }, signal);
  assert.equal(made.runnable, true, JSON.stringify(made.questions));
  const [entry, ...rest] = rowsOf(made.unchecked);
  assert.deepEqual([entry.ref, entry.value, rest.length], [targetPath, "Tables/dbo/customer", 0]);
  assert.equal(entry.remedy, undefined);
  assert.deepEqual(entry.lists.map((list) => list.split(" ")[0]), ["onelake/64", "onelake/72"]);
  const matched = await operationHandlers.operation_plan(runtime, { goal, answers }, signal);
  assert.equal(matched.unchecked, undefined);
  const calls = [];
  const view = await settledRun(await corpusRuntime(t, service(calls)), { goal, answers: stated }, signal);
  assert.equal(view.status, "needs_confirmation", JSON.stringify(view.error ?? view.questions ?? null));
  assert.deepEqual(view.confirmation.unchecked, made.unchecked);
  assert.equal(calls.some((call) => call.path.endsWith("/unity-catalog/tables")), false);
});

test("an existing location stated as a value, with no list to read it, is listed as unchecked with no lists", async (t) => {
  const runtime = await corpusRuntime(t, service([]));
  const made = await operationHandlers.operation_plan(runtime, { goal, answers: { "g1/choice:body:target": { branch: "amazonS3" }, "g1/body:target.amazonS3.location": { value: "https://bucket.s3.amazonaws.com" } } }, signal);
  assert.deepEqual(rowsOf(made.unchecked), [{ ref: "g1/body:target.amazonS3.location", value: "https://bucket.s3.amazonaws.com" }]);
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
  assert.deepEqual(rowsOf(mixed.unchecked).map((entry) => [entry.ref, entry.value]), [[`${element}target.oneLake.path`, ["Files/raw"]]]);
  assert.equal((await plan([matched, matched])).unchecked, undefined);
  const replaced = await operationHandlers.operation_plan(runtime, { goal: { operations: ["fabric/379"] }, answers: { ...listed([matched, matched]), [`${element}target.oneLake.path/each:1`]: { value: "Files/raw" } } }, signal);
  assert.equal(replaced.runnable, true, JSON.stringify(replaced.questions));
  assert.deepEqual(rowsOf(replaced.unchecked).map((entry) => [entry.ref, entry.value]), [[`${element}target.oneLake.path`, ["Files/raw"]]]);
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
  assert.equal(made.defaulted, undefined);
  const internal = await planOf(runtime, { goal, answers: unstated });
  const row = inputRow(internal, "body:path");
  assert.equal(row.state, "defaulted");
  assert.deepEqual([row.binding.identity_from, row.binding.parts, row.binding.separator], ["g1/path_parameters:itemId", [{ literal: "Tables" }, { field: "response:value[].properties.defaultSchema", optional: true }], "/"]);
  assert.deepEqual(stepEntries(internal).filter((step) => step.role === "lookup").map((step) => step.operation).sort(), ["fabric/106", "fabric/106", "fabric/343", "fabric/343", "fabric/410", "onelake/64"]);
  const { calls, view: first } = await defaultedRun(t, lakehouses);
  assert.equal(first.status, "needs_confirmation", JSON.stringify(first.error ?? first.questions ?? null));
  assert.deepEqual(defaultedRows(first), [{ ref: "g1/body:path", value: "Tables/dbo", from: "CRM_Silver" }]);
  assert.equal(targetRows(first).some((target) => target.ref === "g1/body:path"), false);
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
    assert.equal(first.status, "needs_confirmation", JSON.stringify(first.error ?? first.questions ?? null));
    const view = await settledRun(runtime, { run_id: first.run_id, confirm: first.confirmation.digest }, signal);
    assert.equal(view.status, "completed", JSON.stringify(view.error ?? null));
    const writes = calls.filter((call) => call.method !== "GET");
    assert.equal(writes.length, 1);
    assert.equal(writes[0].body.path, sent);
    assert.equal(calls.length, 6);
  }
});

test("question 03 asks for the folder when the destination is not in the lakehouses list, with the folder's own question", async (t) => {
  const { view, runtime, calls } = await defaultedRun(t, {});
  assert.equal(view.status, "needs_answer", JSON.stringify(view));
  const [question] = runQuestions(view);
  assert.equal(question.ref, "g1/body:path");
  assert.equal(question.form.value, true);
  assert.equal(question.form.format, "onelake-item-path");
  assert.match(question.ask, /^No default is filled for g1\/body:path/u);
  assert.deepEqual(view.error, { code: "default_unavailable" });
  const answered = await settledRun(runtime, { run_id: view.run_id, answers: { "g1/body:path": { value: "Tables" } } }, signal);
  assert.equal(answered.status, "needs_confirmation", JSON.stringify(answered.error ?? answered.questions ?? null));
  assert.equal(answered.confirmation.defaulted, undefined);
  const done = await settledRun(runtime, { run_id: view.run_id, confirm: answered.confirmation.digest }, signal);
  assert.equal(done.status, "completed", JSON.stringify(done.error ?? null));
  assert.equal(calls.find((call) => call.method !== "GET").body.path, "Tables");
});

test("question 03 asks for the folder when the target path is stated, not matched in the tables list", async (t) => {
  const runtime = await corpusRuntime(t, service([]));
  const made = await operationHandlers.operation_plan(runtime, { goal, answers: { ...unstated, [targetPath]: { value: "Tables/dbo/customer" } } }, signal);
  assert.equal(made.runnable, false);
  const question = formOf(made, "g1/body:path");
  assert.ok(questionRefs(made).includes("g1/body:path"));
  assert.equal(question.value, true);
  assert.equal(question.default_when, undefined);
  const first = await operationHandlers.operation_plan(runtime, { goal }, signal);
  assert.equal(formOf(first, "g1/body:path").default_when, targetPath);
  assert.equal(inputRow(await planOf(runtime, { goal, answers }), "body:path").state, "stated");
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
  const internal = await planOf(runtime, { goal: bulk, answers: given });
  const row = inputRow(internal, "body:createShortcutRequests[].path");
  assert.equal(row.state, "defaulted");
  assert.deepEqual(row.binding.lookups.map((lookup) => lookup.at), [[0], [1]]);
  assert.equal(stepEntries(internal).filter((step) => step.operation === "fabric/410").length, 1);
  const mixedTargets = { ...given, [`${element}target.oneLake.path`]: { each: [answers[targetPath], { value: "Files/raw" }] } };
  const mixed = await operationHandlers.operation_plan(runtime, { goal: bulk, answers: mixedTargets }, signal);
  assert.ok(questionRefs(mixed).includes(`${element}path`));
  assert.deepEqual(formOf(mixed, `${element}path`).default_elements, [[0]]);
  assert.equal(mixed.defaulted, undefined);
  const partlyRequest = { goal: bulk, answers: { ...mixedTargets, [`${element}path`]: { value: [null, "Files"] } } };
  const partly = await operationHandlers.operation_plan(runtime, partlyRequest, signal);
  assert.equal(partly.runnable, true, JSON.stringify([partly.questions, partly.blocked]));
  assert.equal(partly.defaulted, undefined);
  const partRow = inputRow(await planOf(runtime, partlyRequest), "body:createShortcutRequests[].path");
  assert.equal(partRow.state, "defaulted");
  assert.deepEqual([partRow.binding.value, partRow.binding.lookups.map((lookup) => lookup.at)], [[null, "Files"], [[0]]]);
  await assert.rejects(operationHandlers.operation_plan(runtime, { goal: bulk, answers: { ...mixedTargets, [`${element}path`]: { value: ["Tables/dbo", null] } } }, signal), (error) => error.code === "answer_form_invalid" && error.message.includes("[[0]]"));
  const calls = [];
  const tables = service(calls);
  const listed = async (address, init) => new URL(String(address)).pathname.endsWith("/unity-catalog/tables") ? json({ tables: ["customer", "orders"].map((name) => ({ name, catalog_name: erpLakehouse, schema_name: "dbo", table_type: "EXTERNAL", storage_location: `https://onelake.dfs.fabric.microsoft.com/${erpWorkspace}/${erpLakehouse}/Tables/dbo/${name}` })) }) : tables(address, init);
  const first = await settledRun(await corpusRuntime(t, listed), { goal: bulk, answers: given }, signal);
  assert.equal(first.status, "needs_confirmation", JSON.stringify(first.error ?? first.questions ?? null));
  assert.deepEqual(defaultedRows(first), [{ ref: `${element}path`, elements: [[0], [1]], value: "Tables/dbo", from: "CRM_Silver" }]);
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
  assert.equal(first.status, "needs_confirmation", JSON.stringify(first.error ?? first.questions ?? null));
  assert.deepEqual(defaultedRows(first).map((entry) => [entry.ref, entry.elements, entry.value]), [[`${element}path`, [[0]], "Tables/dbo"]]);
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
  const defaultStep = stepEntries(await planOf(runtime, { goal, answers: given })).find((step) => step.operation === "fabric/410");
  assert.ok(defaultStep.repeat !== undefined, JSON.stringify(defaultStep));
  const first = await settledRun(runtime, { goal, answers: given }, signal);
  assert.equal(first.status, "needs_confirmation", JSON.stringify(first.error ?? first.questions ?? null));
  assert.deepEqual(defaultedRows(first).map((entry) => [entry.item, entry.value, entry.from]).sort(), [["CRM_Bronze", "Tables", "CRM_Bronze"], ["CRM_Silver", "Tables/dbo", "CRM_Silver"]]);
  await settledRun(runtime, { run_id: first.run_id, confirm: first.confirmation.digest }, signal);
  const writes = calls.filter((call) => call.method !== "GET");
  assert.deepEqual(writes.map((call) => [call.path.split("/")[5], call.body.path]).sort(), [[crmLakehouse, "Tables/dbo"], [bronze, "Tables"]]);
});

test("question 03 asks for the folder when the target is named in the item's Files list, not its tables list", async (t) => {
  const runtime = await corpusRuntime(t, service([]));
  const named = { ...unstated, [targetPath]: { match: { name: "raw" } } };
  const request = { goal, answers: { ...named, [`${targetPath}/list:`]: { branch: filesKey } } };
  const made = await operationHandlers.operation_plan(runtime, request, signal);
  assert.ok(stepEntries(await planOf(runtime, request)).some((step) => step.operation === "onelake/72"));
  assert.ok(questionRefs(made).includes("g1/body:path"));
  assert.equal(formOf(made, "g1/body:path").value, true);
  assert.equal(formOf(made, "g1/body:path").default_when, undefined);
});

test("question 03 over a set of the target's tables defaults the folder for each record the set selects", async (t) => {
  const runtime = await corpusRuntime(t, service([]));
  const request = { goal, answers: { ...unstated, [targetPath]: { set: { where: { schema_name: "dbo" } } } } };
  const made = await operationHandlers.operation_plan(runtime, request, signal);
  assert.equal(inputRow(await planOf(runtime, request), "body:path").state, "defaulted", JSON.stringify([made.questions, made.blocked]));
  assert.equal(made.runnable, true, JSON.stringify([made.questions, made.blocked]));
  const every = { ...unstated, [targetPath]: { set: "all" } };
  const asked = await operationHandlers.operation_plan(runtime, { goal, answers: every }, signal);
  const choiceRef = questionRefs(asked).find((ref) => ref.startsWith(`${targetPath}/list:`));
  const files = rowsOf(formOf(asked, choiceRef).branch).find((row) => row.branch.startsWith("onelake/72"));
  const listedRequest = { goal, answers: { ...every, [choiceRef]: { branch: files.branch } } };
  assert.equal(inputRow(await planOf(runtime, listedRequest), "body:path").state, "unresolved");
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

test("question 03's first plan gives every connection entry one shared form, the form its own question shows once its branch is chosen", async (t) => {
  const runtime = await corpusRuntime(t, service([]));
  const made = await operationHandlers.operation_plan(runtime, { goal }, signal);
  const entries = branchMembersOf(made, "g1/choice:body:target").filter((entry) => entry.ref.endsWith(".connectionId") && entry.form !== undefined);
  assert.ok(entries.length >= 7, JSON.stringify(entries.map((entry) => entry.ref)));
  assert.equal(new Set(entries.map((entry) => entry.form)).size, 1);
  const [first] = entries;
  assert.equal(first.ref, "g1/body:target.amazonS3.connectionId");
  const chosen = await operationHandlers.operation_plan(runtime, { goal, answers: { "g1/choice:body:target": { branch: first.branch } } }, signal);
  assert.deepEqual(resolvedForm(made, first.ref), resolvedForm(chosen, first.ref));
});

test("a search reply carries no plan-first text: the rule is in the instructions, and by_name marks the writes that take names", async (t) => {
  const runtime = await corpusRuntime(t, service([]));
  const found = await operationHandlers.operation_search(runtime, { method: "POST", path: "/v1/workspaces/{}/items/{}/shortcuts" }, signal);
  assert.ok(found.items.some((item) => item.id === "fabric/378" && item.effect === "write" && item.by_name !== undefined));
  assert.equal(found.next, undefined);
  assert.equal(compactItems(found).next, undefined);
  assert.equal(searchResult.plan_first, undefined);
  const plain = await operationHandlers.operation_search(runtime, { method: "GET", path: "/v1/workspaces" }, signal);
  assert.ok(plain.items.length > 0);
  assert.equal(Object.hasOwn(plain, "next"), false);
  const read = await operationHandlers.operation_search(runtime, { method: "GET", path: "/v1/workspaces/{}/items" }, signal);
  assert.ok(read.items.length > 0 && read.items.every((item) => item.effect === "read" && item.sources !== undefined), JSON.stringify(read.items));
  assert.equal(Object.hasOwn(read, "next"), false);
});

test("a run's own plans show every list a set may use, the branch entries' lists among them, and no pointer to lists", async (t) => {
  const runtime = await corpusRuntime(t, service([]));
  const { plan, request } = await createRunFactory({ corpus: runtime.planning }).plan({ goal });
  assert.equal(plan.runnable, false);
  assert.equal(request.lists, true);
  const view = runCatalogView({ plan, questions: [...plan.questions] }, new ReplyForms());
  assert.deepEqual(Object.keys(view.lists).sort(), ["fabric/106", "fabric/15", "fabric/343"]);
  assert.equal(view.named_records, undefined);
});

test("a set form names its list key, and the reply shows a list's conditions only once a set answer reads it", async (t) => {
  const runtime = await corpusRuntime(t, service([]));
  const answers = { "g1/path_parameters:workspaceId": { set: { where: { displayName: { starts_with: "CRM" } } } }, "g1/choice:body:target": { branch: "oneLake" } };
  const made = await operationHandlers.operation_plan(runtime, { goal, answers }, signal);
  assert.equal(formOf(made, "g1/body:target.oneLake.workspaceId").set, "fabric/106");
  assert.deepEqual(Object.keys(made.lists), ["fabric/106"]);
  assert.equal(made.named_records, undefined);
  const items = { ...answers, "g1/path_parameters:itemId": { set: { where: { type: "Lakehouse" } } } };
  const shown = await operationHandlers.operation_plan(runtime, { goal, answers: items }, signal);
  assert.ok(Object.values(shown.forms).some((form) => form.set !== undefined));
  assert.deepEqual(Object.keys(shown.lists).sort(), ["fabric/106", "fabric/343"]);
  assert.equal(shown.named_records, undefined);
});

test("a connection's two gateway inputs show the same set, so one may answer same_as the other, before the branch is chosen and in their own questions after", async (t) => {
  const runtime = await corpusRuntime(t, service([]));
  const connection = { operations: ["fabric/16"] };
  const made = await operationHandlers.operation_plan(runtime, { goal: connection }, signal);
  const members = ["g1/body:gatewayId", "g1/body:credentialDetails.credentials.values[].gatewayId"];
  assert.ok(members.every((member) => formKeyOf(made, member) !== undefined), JSON.stringify(branchMembersOf(made, "g1/choice:body:")));
  assert.deepEqual(formOf(made, members[1]), { ...formOf(made, members[0]), each: true });
  assert.equal(formOf(made, members[1]).set, formOf(made, members[0]).set);
  const chosen = await operationHandlers.operation_plan(runtime, { goal: connection, answers: { "g1/choice:body:": { branch: "OnPremisesGateway" } } }, signal);
  for (const member of members) assert.deepEqual(resolvedForm(made, member), resolvedForm(chosen, member), member);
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

test("question 03 with the target table named alone plans with no question: the plan searches the path in the tables list for each schema and in the Files list", async (t) => {
  const runtime = await corpusRuntime(t, service([]));
  const made = await operationHandlers.operation_plan(runtime, { goal, answers: bareName }, signal);
  assert.equal(made.runnable, true, JSON.stringify([made.questions, made.blocked]));
  assert.equal(made.questions, undefined);
  assert.equal(made.searched, undefined);
  const internal = await planOf(runtime, { goal, answers: bareName });
  const steps = stepEntries(internal);
  assert.deepEqual(steps.filter((step) => step.role === "lookup").map((step) => step.operation).sort(), ["fabric/106", "fabric/106", "fabric/343", "fabric/343", "fabric/410", "onelake/64", "onelake/72"]);
  assert.deepEqual(steps.filter((step) => step.role === "search").map((step) => [step.step, step.operation]), [["g1/body:target.oneLake.path/query_parameters:schema_name", "onelake/62"]]);
  const searched = inputEntries(internal).find((entry) => entry.binding?.kind === "searched");
  assert.deepEqual([searched.ref, searched.binding.step, searched.binding.first_value], ["g1/body:target.oneLake.path/query_parameters:schema_name", "g1/body:target.oneLake.path/query_parameters:schema_name", "dbo"]);
  assert.equal(inputRow(internal, "body:path").state, "defaulted");
});

test("question 03 with the target table named alone, in dbo and in history, reads dbo's tables first and takes the dbo table: no schemas list, no other schema, no pick", async (t) => {
  const calls = [];
  const runtime = await corpusRuntime(t, searching(calls, { tables: { dbo: ["Customer"], history: ["Customer"] }, names: ["dbo", "history"] }));
  const first = await settledRun(runtime, { goal, answers: { ...unstated, [targetPath]: { match: { name: "customer" } } } }, signal);
  assert.equal(first.status, "needs_confirmation", JSON.stringify(first.error ?? first.questions ?? null));
  assert.deepEqual(readSequence(calls), ["fabric/106", "fabric/343", "fabric/343", "onelake/64 dbo", "onelake/72", "fabric/410"]);
  assert.deepEqual(defaultedRows(first).map((input) => [input.ref, input.value]), [["g1/body:path", "Tables/dbo"]]);
  const targets = targetRows(first).filter((entry) => entry.ref === targetPath);
  assert.deepEqual(targets.map((target) => [target.id, target.chosen]), [["Tables/dbo/Customer", undefined]]);
  const done = await settledRun(runtime, { run_id: first.run_id, confirm: first.confirmation.digest }, signal);
  assert.equal(done.status, "completed", JSON.stringify(done.error ?? null));
  const writes = calls.filter((call) => call.method !== "GET");
  assert.equal(writes.length, 1);
  assert.equal(writes[0].body.path, "Tables/dbo");
  assert.deepEqual(writes[0].body.target, { oneLake: { workspaceId: erpWorkspace, itemId: erpLakehouse, path: "Tables/dbo/Customer" } });
});

test("question 03 with the target table named alone and absent from dbo reads dbo, then the schemas list, then each other schema, and takes the one fit", async (t) => {
  const calls = [];
  const runtime = await corpusRuntime(t, searching(calls, { tables: { dbo: ["orders"], sales: ["customer"] } }));
  const first = await settledRun(runtime, { goal, answers: bareName }, signal);
  assert.equal(first.status, "needs_confirmation", JSON.stringify(first.error ?? first.questions ?? null));
  assert.deepEqual(readSequence(calls).filter((read) => read.startsWith("onelake/6")), ["onelake/64 dbo", "onelake/62", "onelake/64 sales", "onelake/64 staging"]);
  assert.equal(readSequence(calls).filter((read) => read === "onelake/72").length, 1);
  assert.equal(targetRows(first).find((entry) => entry.ref === targetPath).id, "Tables/sales/customer");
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
    assert.equal(done.status, "completed", JSON.stringify([form, done.error ?? done.questions ?? null]));
    assert.deepEqual(done.result.records.map((record) => record.name), ["in_dbo"], form);
    assert.deepEqual(readSequence(calls).filter((read) => read.startsWith("onelake/6")), ["onelake/64 dbo"], form);
  }
});

test("question 03 with the target table named alone gives candidates when the name fits in two schemas other than dbo, and a picked one is sent", async (t) => {
  const calls = [];
  const runtime = await corpusRuntime(t, searching(calls, { tables: { sales: ["customer"], staging: ["customer"] } }));
  const first = await settledRun(runtime, { goal, answers: bareName }, signal);
  assert.equal(first.status, "needs_answer", JSON.stringify(first.error ?? null));
  const [question] = runQuestions(first);
  assert.equal(question.ref, targetPath);
  assert.deepEqual(candidateRows(first, targetPath).map((candidate) => candidate.id), ["Tables/sales/customer", "Tables/staging/customer"]);
  assert.deepEqual(readSequence(calls).filter((read) => read.startsWith("onelake/6")), ["onelake/64 dbo", "onelake/62", "onelake/64 sales", "onelake/64 staging"]);
  const sales = candidateRows(first, targetPath).find((candidate) => candidate.id === "Tables/sales/customer");
  const confirming = await settledRun(runtime, { run_id: first.run_id, answers: { [targetPath]: { token: sales.token } } }, signal);
  assert.equal(confirming.status, "needs_confirmation", JSON.stringify(confirming.error ?? confirming.questions ?? null));
  await settledRun(runtime, { run_id: first.run_id, confirm: confirming.confirmation.digest }, signal);
  assert.equal(calls.find((call) => call.method !== "GET").body.target.oneLake.path, "Tables/sales/customer");
});

test("question 03 with the target named alone gives candidates from both lists when it fits a table and a Files entry, each labelled by its list", async (t) => {
  const calls = [];
  const runtime = await corpusRuntime(t, searching(calls, { files: ["customer"] }));
  const first = await settledRun(runtime, { goal, answers: bareName }, signal);
  assert.equal(first.status, "needs_answer", JSON.stringify(first.error ?? null));
  const [question] = runQuestions(first);
  assert.equal(question.ref, targetPath);
  const candidates = candidateRows(first, targetPath);
  assert.deepEqual(candidates.map((candidate) => [candidate.id, candidate.list.split(" (")[1]]), [["Tables/dbo/Customer", "onelake/64)"], ["customer", "onelake/72)"]]);
  assert.ok(question.ask.includes("onelake/64") && question.ask.includes("onelake/72"), question.ask);
  const file = candidates.find((candidate) => candidate.list.includes("onelake/72"));
  const answered = await settledRun(runtime, { run_id: first.run_id, answers: { [targetPath]: { token: file.token } } }, signal);
  assert.equal(answered.status, "needs_answer", JSON.stringify(answered.error ?? null));
  assert.equal(runQuestions(answered)[0].ref, "g1/body:path");
});

test("question 03 with the target named alone asks when it fits no list", async (t) => {
  const calls = [];
  const runtime = await corpusRuntime(t, searching(calls, { tables: { dbo: ["orders"] } }));
  const first = await settledRun(runtime, { goal, answers: bareName }, signal);
  assert.equal(first.status, "needs_answer", JSON.stringify(first.error ?? null));
  assert.deepEqual(first.error, { code: "no_match" });
  const [question] = runQuestions(first);
  assert.equal(question.ref, targetPath);
  assert.equal(question.form.value, true);
  assert.equal(question.form.token, undefined);
  assert.equal(first.candidates, undefined);
  assert.equal(calls.some((call) => call.method !== "GET"), false);
});

test("question 03 with the table's schema in the match reads only that schema's tables, as before", async (t) => {
  const calls = [];
  const runtime = await corpusRuntime(t, searching(calls));
  const internal = await planOf(runtime, { goal, answers: { ...unstated, [targetPath]: { match: { name: "customer", schema_name: "dbo" } } } });
  assert.equal(inputEntries(internal).some((entry) => entry.binding?.kind === "searched"), false);
  assert.equal(stepEntries(internal).some((step) => step.role === "search"), false);
  const first = await settledRun(runtime, { goal, answers: { ...unstated, [targetPath]: { match: { name: "customer", schema_name: "dbo" } } } }, signal);
  assert.equal(first.status, "needs_confirmation", JSON.stringify(first.error ?? first.questions ?? null));
  assert.deepEqual(tableReads(calls).map((call) => call.query.schema_name), ["dbo"]);
  assert.equal(calls.some((call) => call.path.endsWith("/unity-catalog/schemas") || call.host === "api.onelake.fabric.microsoft.com"), false);
});

test("question 03 still takes a branch answer as the person's choice of list, and then searches only the tables list, dbo first", async (t) => {
  const calls = [];
  const runtime = await corpusRuntime(t, searching(calls));
  const answers = { ...bareName, [`${targetPath}/list:`]: { branch: "onelake/64 response:tables[]" } };
  const made = await operationHandlers.operation_plan(runtime, { goal, answers }, signal);
  assert.equal(made.runnable, true, JSON.stringify(made.questions));
  assert.equal(stepEntries(await planOf(runtime, { goal, answers })).some((step) => step.operation === "onelake/72"), false);
  const first = await settledRun(runtime, { goal, answers }, signal);
  assert.equal(first.status, "needs_confirmation", JSON.stringify(first.error ?? first.questions ?? null));
  assert.equal(calls.some((call) => call.host === "api.onelake.fabric.microsoft.com"), false);
  assert.deepEqual(readSequence(calls).filter((read) => read.startsWith("onelake/6")), ["onelake/64 dbo"]);
});

test("question 03 with the target named alone and found only in the Files list fills no folder by default, and asks for it", async (t) => {
  const calls = [];
  const runtime = await corpusRuntime(t, searching(calls, { tables: {}, files: ["customer"] }));
  const first = await settledRun(runtime, { goal, answers: bareName }, signal);
  assert.equal(first.status, "needs_answer", JSON.stringify(first.error ?? null));
  assert.deepEqual(first.error, { code: "default_unavailable" });
  const [question] = runQuestions(first);
  assert.equal(question.ref, "g1/body:path");
  assert.match(question.ask, /^No default is filled for g1\/body:path: g1\/body:target\.oneLake\.path was found in the list of onelake\/72/u);
  assert.equal(calls.some((call) => call.method !== "GET"), false);
});

test("question 03 with the target named alone takes a Files folder whose last segment is that name, and asks for the folder rather than defaulting it", async (t) => {
  const calls = [];
  const runtime = await corpusRuntime(t, searching(calls, { tables: {}, folders: ["Files/customer"] }));
  const first = await settledRun(runtime, { goal, answers: bareName }, signal);
  assert.equal(first.status, "needs_answer", JSON.stringify(first.error ?? null));
  assert.deepEqual(first.error, { code: "default_unavailable" });
  const [question] = runQuestions(first);
  assert.equal(question.ref, "g1/body:path");
  assert.equal(question.form.default_when, undefined);
  assert.match(question.ask, /^No default is filled for g1\/body:path: g1\/body:target\.oneLake\.path was found in the list of onelake\/72/u);
  const answered = await settledRun(runtime, { run_id: first.run_id, answers: { "g1/body:path": { value: "Files" } } }, signal);
  assert.equal(answered.status, "needs_confirmation", JSON.stringify(answered.error ?? answered.questions ?? null));
  const target = targetRows(answered).find((entry) => entry.ref === targetPath);
  assert.equal(target.id, "Files/customer");
  assert.equal(answered.confirmation.defaulted, undefined);
  assert.equal(calls.some((call) => call.method !== "GET"), false);
});

test("an unknown ref is refused naming it, with the valid refs and the forms they take", async (t) => {
  const runtime = await corpusRuntime(t, service([]));
  const refused = await operationHandlers.operation_plan(runtime, { goal, answers: { "g1/nope": { value: "x" } } }, signal).then(() => undefined, (error) => error);
  assert.equal(refused?.code, "answer_ref_unknown");
  assert.equal(refused.details.ref, "g1/nope");
  const reply = refused.details.reply;
  assert.ok(rowsOf(reply.valid_refs).some((entry) => entry.ref === "g1/path_parameters:workspaceId"));
  assert.deepEqual(formOf(reply, "g1/path_parameters:workspaceId").match, ["displayName"]);
  assert.equal(reply.named_records, undefined);
  assert.equal(apiOperationsErrorResult(refused).error.ref, "g1/nope");
  assert.deepEqual(apiOperationsErrorResult(refused).valid_refs, reply.valid_refs);
});

test("a when-present choice not yet open is listed once under optional with its branches and the members that open it, and answering one of them, or its branch, opens it", async (t) => {
  const runtime = await corpusRuntime(t, service([]));
  const request = { goal: { operations: ["fabric/700"] } };
  const members = ["body:itemReference.itemId", "body:itemReference.workspaceId"];
  const choiceRef = "g1/choice:body:itemReference";
  const made = await operationHandlers.operation_plan(runtime, request, signal);
  assert.deepEqual(rowsOf(made.optional).filter((row) => row.ref === choiceRef).length, 1);
  assert.deepEqual(formOf(made, choiceRef), { branch: { columns: ["branch"], rows: [["ById"]] }, members: members.map((member) => `g1/${member}`) });
  const built = await planOf(runtime, request);
  assert.deepEqual(optionalEntries(built).find((entry) => entry.ref === choiceRef), { ref: choiceRef, kind: "choice", branches: ["ById"], members });
  assert.ok(inputEntries(built).every((row) => !members.includes(row.ref.slice("g1/".length))));
  assert.deepEqual(members.map((member) => built.inputs.find((input) => input.ref === `g1/${member}`)?.state), ["not_chosen", "not_chosen"]);
  const opened = await operationHandlers.operation_plan(runtime, { ...request, answers: { [`g1/${members[0]}`]: { match: { displayName: "Sales" } } } }, signal);
  assert.equal(rowsOf(opened.optional).some((entry) => entry.ref === choiceRef), false);
  assert.ok(questionRefs(opened).includes(`g1/${members[1]}`), JSON.stringify(questionRefs(opened)));
  const branched = await operationHandlers.operation_plan(runtime, { ...request, answers: { [choiceRef]: { branch: "ById" } } }, signal);
  assert.equal(rowsOf(branched.optional).some((entry) => entry.ref === choiceRef), false);
  assert.ok(members.every((member) => questionRefs(branched).includes(`g1/${member}`)), JSON.stringify(questionRefs(branched)));
});

test("a question's reason stays in the plan, and the reply shows no ask where the ref and form say all: every question of a two-goal plan keeps its why", async (t) => {
  const runtime = await corpusRuntime(t, service([]));
  const request = { goal: { operations: ["fabric/378", "fabric/378"] } };
  const made = await operationHandlers.operation_plan(runtime, request, signal);
  assert.ok(questionRefs(made).some((ref) => ref.startsWith("g2/")));
  assert.equal(made.questions.columns.includes("ask"), false);
  assert.equal(formKeyOf(made, "g1/path_parameters:workspaceId"), formKeyOf(made, "g2/path_parameters:workspaceId"));
  assert.equal(formKeyOf(made, "g1/choice:body:target"), formKeyOf(made, "g2/choice:body:target"));
  for (const question of (await planOf(runtime, request)).questions) assert.match(question.why ?? "", /fabric\/378/u, question.ref);
});

test("question 03's replies stay within their size budgets, and every field the agents used is still there", async (t) => {
  const size = (reply) => JSON.stringify(reply).length;
  const plan = (request) => operationHandlers.operation_plan(runtime, { goal, ...request }, signal).catch(apiOperationsErrorResult);
  const runtime = await corpusRuntime(t, service([]));
  const first = await plan({});
  const chosen = await plan({ answers: { "g1/choice:body:target": { branch: "oneLake" } } });
  const runnable = await plan({ answers });
  const refused = await plan({ answers: { "g1/path:workspaceId": answers["g1/path_parameters:workspaceId"] } });
  const confirming = await settledRun(runtime, { goal, answers: unstated }, signal);
  const discarded = await operationHandlers.operation_run(runtime, { run_id: confirming.run_id, discard: true }, signal);
  const asking = await settledRun(await corpusRuntime(t, searching([], { tables: { sales: ["customer"], history: ["customer"] }, names: ["dbo", "sales", "history"] })), { goal, answers: { ...bareName, [`${targetPath}/list:`]: { branch: "onelake/64 response:tables[]" } } }, signal);
  const found = await operationHandlers.operation_search(runtime, { dimensions: ["create", "shortcut", "whole", "lakehouse", "workspace", null, "user"], limit: 10 }, signal);
  const sizes = { first: size(first), chosen: size(chosen), runnable: size(runnable), refused: size(refused), confirming: size(confirming), asking: size(asking), discarded: size(discarded), found: size(found) };
  t.diagnostic(JSON.stringify(sizes));
  const budgets = { first: 3800, chosen: 2500, runnable: 450, refused: 3900, confirming: 1300, asking: 1200, discarded: 70, found: 1300 };
  for (const [name, budget] of Object.entries(budgets)) assert.ok(sizes[name] <= budget, `${name}: ${sizes[name]} > ${budget}`);
  assert.deepEqual(rowsOf(first.questions).map((row) => row.ref), ["g1/choice:body:target", "g1/path_parameters:workspaceId", "g1/path_parameters:itemId", "g1/body:name", "g1/body:path"]);
  assert.deepEqual(formOf(first, "g1/path_parameters:workspaceId").match, ["displayName"]);
  assert.ok(formOf(first, targetPath).match_by_list["onelake/64 response:tables[]"].includes("schema_name"));
  for (const ref of ["g1/path_parameters:itemId", "g1/body:target.oneLake.itemId"]) assert.ok(narrowValues(first, formOf(first, ref), "type").includes("Lakehouse"), ref);
  const [oneLake] = rowsOf(formOf(first, "g1/choice:body:target").branch);
  assert.deepEqual([oneLake.branch, oneLake.members], ["oneLake", ["itemId", "workspaceId", "path", "connectionId"]]);
  assert.equal(formOf(first, "g1/body:path").default_when, targetPath);
  for (const reply of [first, chosen, runnable]) assert.ok(rowsOf(reply.optional).some((row) => row.ref === "g1/query_parameters:shortcutConflictPolicy"));
  assert.equal(runnable.runnable, true);
  assert.equal(confirming.status, "needs_confirmation", JSON.stringify(confirming.error ?? confirming.questions ?? null));
  assert.equal(typeof confirming.run_id, "string");
  assert.equal(typeof confirming.confirmation.digest, "string");
  assert.deepEqual(targetRows(confirming).map((row) => [row.ref, row.name, typeof row.id, row.records_read]), [
    ["g1/path_parameters:workspaceId", "CRM Data Products [Dev]", "string", 2], ["g1/path_parameters:itemId", "CRM_Silver", "string", 1],
    ["g1/body:target.oneLake.workspaceId", "ERP Data Products [Dev]", "string", 2], ["g1/body:target.oneLake.itemId", "ERP_Silver", "string", 1],
    [targetPath, "customer", "string", 1],
  ]);
  assert.deepEqual(defaultedRows(confirming), [{ ref: "g1/body:path", value: "Tables/dbo", from: "CRM_Silver" }]);
  assert.deepEqual(writeRows(confirming).map((row) => [row.operation, row.method, row.url.endsWith("/shortcuts"), row.body.target.oneLake.path]), [["fabric/378", "POST", true, "Tables/dbo/customer"]]);
  assert.deepEqual(discarded, { run_id: confirming.run_id, status: "stopped" });
  assert.deepEqual(asking.error, { code: "several_matches" });
  assert.deepEqual(candidateRows(asking, targetPath).map((row) => row.id).sort(), ["Tables/history/customer", "Tables/sales/customer"]);
  assert.equal(found.next, undefined);
  assert.deepEqual(found.items.columns, ["id", "operation", "method", "path", "sources"]);
  assert.ok(found.by_name["fabric/378"].includes("body:target.oneLake.path"));
  assert.ok(Object.keys(found.linked_operations).every((id) => !found.items.rows.some((row) => row[0] === id)));
});
