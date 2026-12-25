import assert from "node:assert/strict";
import test from "node:test";
import { operationHandlers } from "../dist/src/server/operations.js";
import { corpusRuntime, json, signal } from "./support/corpus.mjs";
import { candidateRows, runQuestions, settledRun } from "./support/runs.mjs";
import { inputEntries, planOf, rowsOf, stepEntries } from "./support/plan-groups.mjs";
import { refusedAs } from "./support/refusals.mjs";

const workspace = "aaaaaaaa-0000-4000-8000-000000000001";
const lakehouse = "aaaaaaaa-0000-4000-8000-000000000002";
const sourceWorkspace = "aaaaaaaa-0000-4000-8000-000000000003";
const sourceLakehouse = "aaaaaaaa-0000-4000-8000-000000000004";
const location = (table) => `https://onelake.dfs.fabric.microsoft.com/${sourceWorkspace}/${sourceLakehouse}/Tables/dbo/${table}`;
const tables = ["customer", "orders"].map((name) => ({ name, catalog_name: sourceLakehouse, schema_name: "dbo", table_type: "EXTERNAL", storage_location: location(name) }));

function service(calls, extra = () => undefined) {
  return async (address, init) => {
    const url = new URL(String(address));
    const method = init?.method ?? "GET";
    const body = init?.body === undefined ? undefined : JSON.parse(typeof init.body === "string" ? init.body : Buffer.from(init.body).toString("utf8"));
    calls.push({ method, path: url.pathname, query: Object.fromEntries(url.searchParams), body });
    const own = extra(url, method);
    if (own !== undefined) return own;
    if (method !== "GET") return json({ id: "ffffffff-0000-4000-8000-000000000009" }, 201);
    if (url.pathname === "/v1/workspaces") return json({ value: [{ id: workspace, displayName: "CRM" }, { id: sourceWorkspace, displayName: "ERP" }] });
    if (url.pathname.endsWith("/items")) return json({ value: [{ id: lakehouse, displayName: "CRM_Silver", type: "Lakehouse" }, { id: sourceLakehouse, displayName: "ERP_Silver", type: "Lakehouse" }] });
    if (url.pathname.endsWith("/unity-catalog/tables")) return json({ tables });
    return json({ error: { code: "NotStubbed" } }, 404);
  };
}

async function completed(runtime, request) {
  let view = await settledRun(runtime, request, signal);
  for (let round = 0; view.status === "needs_confirmation" && round < 4; round += 1) view = await settledRun(runtime, { run_id: view.run_id, confirm: view.confirmation.digest }, signal);
  assert.equal(view.status, "completed", JSON.stringify(view.error ?? view.questions ?? null) + JSON.stringify(view).slice(0, 3000));
  return view;
}

const writes = (calls) => calls.filter((call) => call.method !== "GET");

test("F: a data access role's item member path is joined from the request's own workspace and item, never asked", async (t) => {
  const calls = [];
  const runtime = await corpusRuntime(t, service(calls, (url, method) => method === "GET" && url.pathname.includes("/dataAccessRoles/") ? json({ name: "Readers" }, 200, { etag: "\"1\"" }) : undefined));
  const request = {
    goal: { operations: ["fabric/355"] },
    answers: {
      "g1/path_parameters:workspaceId": { id: workspace }, "g1/path_parameters:itemId": { id: lakehouse }, "g1/body:name": { value: "Readers" },
      "g1/body:decisionRules": { each: [{ effect: "Permit", permission: [{ attributeName: "Path", attributeValueIncludedIn: ["*"] }, { attributeName: "Action", attributeValueIncludedIn: ["Read"] }] }] },
      "g1/body:members.fabricItemMembers": { each: [{ itemAccess: ["ReadAll"] }] },
    },
  };
  const made = await operationHandlers.operation_plan(runtime, request, signal);
  assert.equal(made.runnable, true, JSON.stringify(made.questions));
  assert.equal(made.questions, undefined);
  assert.deepEqual(inputEntries(await planOf(runtime, request)).find((input) => input.ref === "g1/body:members.fabricItemMembers[].sourcePath").binding, { kind: "joined", parts: ["g1/path_parameters:workspaceId", "g1/path_parameters:itemId"], separator: "/" });
  await completed(runtime, request);
  assert.deepEqual(writes(calls).find((call) => call.path.endsWith("/dataAccessRoles")).body.members.fabricItemMembers, [{ itemAccess: ["ReadAll"], sourcePath: `${workspace}/${lakehouse}` }]);
  const refused = await operationHandlers.operation_plan(runtime, { ...request, answers: { ...request.answers, "g1/body:members.fabricItemMembers[].sourcePath": { value: "x/y" } } }, signal).catch((error) => error);
  assert.ok(refusedAs("g1/body:members.fabricItemMembers[].sourcePath", "this input takes its value from the record or the runtime, not from")(refused));
});

const shortcut = (operation, prefix, path, extra = {}) => ({
  goal: { operations: [operation] },
  answers: {
    "g1/path_parameters:workspaceId": { id: workspace }, "g1/path_parameters:itemId": { id: lakehouse }, [`g1/${prefix}path`]: { value: "Tables" },
    [`g1/${prefix}name`]: { from_record: { set: `g1/${prefix}target.oneLake.path`, member: "name" } },
    [`g1/${prefix}target.oneLake.workspaceId`]: { id: sourceWorkspace }, [`g1/${prefix}target.oneLake.itemId`]: { id: sourceLakehouse }, [`g1/${prefix}target.oneLake.path`]: path, ...extra,
  },
});

test("C: a set over the tables lookup repeats a single shortcut for each table, sending each table's path", async (t) => {
  const calls = [];
  const runtime = await corpusRuntime(t, service(calls));
  const request = shortcut("fabric/378", "body:", { set: { where: { schema_name: "dbo" } } });
  const made = await operationHandlers.operation_plan(runtime, request, signal);
  assert.equal(made.runnable, true, JSON.stringify(made.questions));
  await completed(runtime, request);
  assert.deepEqual(writes(calls).map((call) => [call.body.name, call.body.target.oneLake.path]), [["customer", "Tables/dbo/customer"], ["orders", "Tables/dbo/orders"]]);
  assert.equal(calls.filter((call) => call.path.endsWith("/unity-catalog/tables")).length, 1);
  assert.equal(calls.filter((call) => call.path.endsWith("/unity-catalog/tables"))[0].query.schema_name, "dbo");
});

test("C: a set over the tables lookup of a bulk create fills one element for each table", async (t) => {
  const calls = [];
  const runtime = await corpusRuntime(t, service(calls));
  const request = {
    goal: { operations: ["fabric/379"] },
    answers: {
      "g1/path_parameters:workspaceId": { id: workspace }, "g1/path_parameters:itemId": { id: lakehouse },
      "g1/body:createShortcutRequests[].path": { value: "Tables" },
      "g1/body:createShortcutRequests[].name": { from_record: { set: "g1/body:createShortcutRequests[].target.oneLake.path", member: "name" } },
      "g1/body:createShortcutRequests[].target.oneLake.workspaceId": { id: sourceWorkspace },
      "g1/body:createShortcutRequests[].target.oneLake.itemId": { id: sourceLakehouse },
      "g1/body:createShortcutRequests[].target.oneLake.path": { set: { where: { schema_name: "dbo" } } },
    },
  };
  const made = await operationHandlers.operation_plan(runtime, request, signal).catch((error) => error);
  assert.equal(made.runnable, true, JSON.stringify(made.questions ?? made.message));
  await completed(runtime, request);
  const sent = writes(calls);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].body.createShortcutRequests.map((entry) => [entry.name, entry.target.oneLake.path]), [["customer", "Tables/dbo/customer"], ["orders", "Tables/dbo/orders"]]);
});

test("G: each Direct Lake table is named from its lakehouse's tables list and sent as its storage location", async (t) => {
  const calls = [];
  const runtime = await corpusRuntime(t, service(calls, (url, method) => method === "POST" && url.pathname.endsWith("/semanticModels") ? json({ id: "eeeeeeee-0000-4000-8000-000000000001", displayName: "Sales" }, 201) : undefined));
  const request = {
    goal: { operations: ["fabric/581"] },
    answers: {
      "g1/path_parameters:workspaceId": { id: workspace }, "g1/body:displayName": { value: "Sales" },
      "g1/body:creationPayload.oneLakeTables": { each: [{ match: { name: "customer", schema_name: "dbo" } }, { match: { name: "orders", schema_name: "dbo" } }] },
      "g1/body:creationPayload.oneLakeTables/path_parameters:workspace": { match: { displayName: "ERP" } },
      "g1/body:creationPayload.oneLakeTables/path_parameters:item": { match: { displayName: "ERP_Silver" } },
    },
  };
  const made = await operationHandlers.operation_plan(runtime, request, signal);
  assert.equal(made.runnable, true, JSON.stringify(made.questions));
  assert.deepEqual(stepEntries(await planOf(runtime, request)).filter((step) => step.operation === "onelake/64").map((step) => step.step), ["g1/body:creationPayload.oneLakeTables/each:0", "g1/body:creationPayload.oneLakeTables/each:1"]);
  await completed(runtime, request);
  assert.deepEqual(writes(calls)[0].body.creationPayload.oneLakeTables, [location("customer"), location("orders")]);
  assert.equal(calls.filter((call) => call.path.endsWith("/unity-catalog/tables")).length, 1);
});

const shortcuts = [
  { name: "customer", path: "Tables", target: { type: "OneLake", oneLake: { workspaceId: sourceWorkspace, itemId: sourceLakehouse, path: "Tables/dbo/customer" } } },
  { name: "orders", path: "Tables", target: { type: "OneLake", oneLake: { workspaceId: sourceWorkspace, itemId: sourceLakehouse, path: "Tables/dbo/orders" } } },
];
const filtered = (where) => ({ goal: { operations: ["fabric/377"] }, answers: { "g1/path_parameters:workspaceId": { id: workspace }, "g1/path_parameters:itemId": { id: lakehouse }, "g1/list": { set: { where } } } });
const target = { "target.oneLake.workspaceId": { match: { displayName: "ERP" } }, "target.oneLake.itemId": { match: { displayName: "ERP_Silver" } } };

test("D: a shortcut list filtered by its target path may name the target table, read from the target item that the same set names", async (t) => {
  const calls = [];
  const runtime = await corpusRuntime(t, service(calls, (url, method) => method === "GET" && url.pathname.endsWith("/shortcuts") ? json({ value: shortcuts }) : undefined));
  const request = filtered({ ...target, "target.oneLake.path": { match: { name: "customer", schema_name: "dbo" } } });
  const made = await operationHandlers.operation_plan(runtime, request, signal);
  assert.equal(made.runnable, true, JSON.stringify(made.questions));
  const view = await completed(runtime, request);
  const read = calls.filter((call) => call.path.endsWith("/unity-catalog/tables"));
  assert.deepEqual(read.map((call) => [call.path, call.query.catalog_name, call.query.schema_name]), [[`/delta/${sourceWorkspace}/${sourceLakehouse}/api/2.1/unity-catalog/tables`, sourceLakehouse, "dbo"]]);
  assert.deepEqual(JSON.stringify(view).match(/Tables\/dbo\/(customer|orders)/gu).filter((entry, index, all) => all.indexOf(entry) === index), ["Tables/dbo/customer"]);
});

test("D: without the target workspace and item stated once each, a named target table is refused and text still works", async (t) => {
  const runtime = await corpusRuntime(t, service([]));
  const refused = await operationHandlers.operation_plan(runtime, filtered({ "target.oneLake.path": { match: { name: "customer" } } }), signal).catch((error) => error);
  assert.ok(refusedAs("g1/list/where:target.oneLake.path", "a record can be named here only when this set also states target")(refused));
  const several = await operationHandlers.operation_plan(runtime, filtered({ ...target, "target.oneLake.itemId": { any_of: [{ match: { displayName: "ERP_Silver" } }, { match: { displayName: "CRM_Silver" } }] }, "target.oneLake.path": { match: { name: "customer" } } }), signal).catch((error) => error);
  assert.ok(refusedAs("g1/list/where:target.oneLake.itemId", "this condition is looked up separately for each record, so it takes")(several));
  assert.equal((await operationHandlers.operation_plan(runtime, filtered({ "target.oneLake.path": "Tables/dbo/customer" }), signal)).runnable, true);
});

test("D: target workspace and item stated by ID still bind the target tables list", async (t) => {
  const calls = [];
  const runtime = await corpusRuntime(t, service(calls, (url, method) => method === "GET" && url.pathname.endsWith("/shortcuts") ? json({ value: shortcuts }) : undefined));
  const request = filtered({ "target.oneLake.workspaceId": sourceWorkspace, "target.oneLake.itemId": sourceLakehouse, "target.oneLake.path": { match: { name: "orders", schema_name: "dbo" } } });
  assert.equal((await operationHandlers.operation_plan(runtime, request, signal)).runnable, true);
  const view = await completed(runtime, request);
  assert.deepEqual(calls.filter((call) => call.path.endsWith("/unity-catalog/tables")).map((call) => [call.path, call.query.catalog_name]), [[`/delta/${sourceWorkspace}/${sourceLakehouse}/api/2.1/unity-catalog/tables`, sourceLakehouse]]);
  assert.deepEqual([...new Set(JSON.stringify(view).match(/Tables\/dbo\/(customer|orders)/gu))], ["Tables/dbo/orders"]);
});

test("D: a named target table that needs a pick is asked at its condition and takes the token", async (t) => {
  const calls = [];
  const paged = (url, method) => method === "GET" && url.pathname.endsWith("/shortcuts") ? json({ value: shortcuts }) : method === "GET" && url.pathname.endsWith("/unity-catalog/tables") ? json({ tables, next_page_token: "more" }) : undefined;
  const runtime = await corpusRuntime(t, service(calls, paged));
  const request = filtered({ "target.oneLake.workspaceId": sourceWorkspace, "target.oneLake.itemId": sourceLakehouse, "target.oneLake.path": { match: { name: "customer", schema_name: "dbo" } } });
  const pending = await settledRun(runtime, request, signal);
  assert.equal(pending.status, "needs_answer", JSON.stringify(pending.error ?? null));
  const [question] = runQuestions(pending);
  assert.equal(question.ref, "g1/list/where:target.oneLake.path");
  const candidate = candidateRows(pending, question.ref).find((entry) => entry.name === "customer");
  assert.equal(candidate.id, "Tables/dbo/customer");
  const view = await completed(runtime, { run_id: pending.run_id, answers: { [question.ref]: { token: candidate.token } } });
  assert.deepEqual([...new Set(JSON.stringify(view).match(/Tables\/dbo\/(customer|orders)/gu))], ["Tables/dbo/customer"]);
});

test("D: an ID given at a target item condition's own ref binds the tables list, and a grouped target item leaves the lookup unavailable", async (t) => {
  const calls = [];
  const runtime = await corpusRuntime(t, service(calls, (url, method) => method === "GET" && url.pathname.endsWith("/shortcuts") ? json({ value: shortcuts }) : undefined));
  const request = filtered({ "target.oneLake.workspaceId": sourceWorkspace, "target.oneLake.itemId": { match: { displayName: "ERP_Silver" } }, "target.oneLake.path": { match: { name: "orders", schema_name: "dbo" } } });
  request.answers["g1/list/where:target.oneLake.itemId"] = { value: sourceLakehouse };
  await completed(runtime, request);
  assert.deepEqual(calls.filter((call) => call.path.endsWith("/unity-catalog/tables")).map((call) => call.path), [`/delta/${sourceWorkspace}/${sourceLakehouse}/api/2.1/unity-catalog/tables`]);
  const grouped = filtered({ "target.oneLake.workspaceId": sourceWorkspace, "target.oneLake.itemId": { $or: [{ match: { displayName: "ERP_Silver" } }, { match: { displayName: "CRM_Silver" } }] }, "target.oneLake.path": { match: { name: "orders" } } });
  const refused = await operationHandlers.operation_plan(runtime, grouped, signal).catch((error) => error);
  assert.ok(refusedAs("g1/list/where:target.oneLake.path", "a record can be named here only when this set also states target")(refused));
});

test("D: a match given at the target path condition's own ref replaces the stated text", async (t) => {
  const calls = [];
  const runtime = await corpusRuntime(t, service(calls, (url, method) => method === "GET" && url.pathname.endsWith("/shortcuts") ? json({ value: shortcuts }) : undefined));
  const request = filtered({ "target.oneLake.workspaceId": sourceWorkspace, "target.oneLake.itemId": sourceLakehouse, "target.oneLake.path": "Tables/dbo/elsewhere" });
  request.answers["g1/list/where:target.oneLake.path"] = { match: { name: "orders", schema_name: "dbo" } };
  const view = await completed(runtime, request);
  assert.equal(calls.filter((call) => call.path.endsWith("/unity-catalog/tables")).length, 1);
  assert.deepEqual([...new Set(JSON.stringify(view).match(/Tables\/dbo\/(customer|orders)/gu))], ["Tables/dbo/orders"]);
});

test("an element of a bulk shortcut that matches no table may be answered with a stated value at its own ref", async (t) => {
  const calls = [];
  const runtime = await corpusRuntime(t, service(calls));
  const request = {
    goal: { operations: ["fabric/379"] },
    answers: {
      "g1/path_parameters:workspaceId": { id: workspace }, "g1/path_parameters:itemId": { id: lakehouse },
      "g1/body:createShortcutRequests[].path": { value: "Files" }, "g1/body:createShortcutRequests[].name": { value: "raw" },
      "g1/body:createShortcutRequests[].target.oneLake.workspaceId": { id: sourceWorkspace }, "g1/body:createShortcutRequests[].target.oneLake.itemId": { id: sourceLakehouse },
      "g1/body:createShortcutRequests[].target.oneLake.path": { each: [{ match: { name: "missing", schema_name: "dbo" } }] },
    },
  };
  const pending = await settledRun(runtime, request, signal);
  assert.equal(pending.status, "needs_answer", JSON.stringify(pending.error ?? null));
  const [question] = runQuestions(pending);
  assert.deepEqual([question.ref, question.form.value], ["g1/body:createShortcutRequests[].target.oneLake.path/each:0", true]);
  await completed(runtime, { run_id: pending.run_id, answers: { [question.ref]: { value: "Files/raw" } } });
  assert.deepEqual(writes(calls)[0].body.createShortcutRequests.map((entry) => entry.target.oneLake.path), ["Files/raw"]);
});

test("C: a set over the target lookup fits its list by every condition its where uses, $or branches included", async (t) => {
  const runtime = await corpusRuntime(t, service([]));
  const request = {
    goal: { operations: ["fabric/379"] },
    answers: {
      "g1/path_parameters:workspaceId": { id: workspace }, "g1/path_parameters:itemId": { id: lakehouse },
      "g1/body:createShortcutRequests[].path": { value: "Tables" },
      "g1/body:createShortcutRequests[].name": { from_record: { set: "g1/body:createShortcutRequests[].target.oneLake.path", member: "name" } },
      "g1/body:createShortcutRequests[].target.oneLake.workspaceId": { id: sourceWorkspace }, "g1/body:createShortcutRequests[].target.oneLake.itemId": { id: sourceLakehouse },
      "g1/body:createShortcutRequests[].target.oneLake.path": { set: { where: { $or: [{ schema_name: "dbo" }, { schema_name: "sales" }] } } },
    },
  };
  const made = await operationHandlers.operation_plan(runtime, request, signal);
  assert.equal(rowsOf(made.questions).some((question) => question.ref.endsWith("/list:")), false);
  assert.deepEqual(stepEntries(await planOf(runtime, request)).filter((step) => step.role === "selection").map((step) => step.operation), ["onelake/64"]);
});
