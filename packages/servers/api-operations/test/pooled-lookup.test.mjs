import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { operationHandlers } from "../dist/src/server/operations.js";
import { corpusRuntime, json, signal } from "./support/corpus.mjs";
import { candidateRows, runQuestions, settledRun, targetRows, writeRows } from "./support/runs.mjs";
import { planOf, stepEntries } from "./support/plan-groups.mjs";

const limits = JSON.parse(await readFile(new URL("../config/runs/limits.json", import.meta.url), "utf8"));
const runTexts = JSON.parse(await readFile(new URL("../config/runs/texts.json", import.meta.url), "utf8"));
const crm = "aaaaaaaa-0000-4000-8000-000000000001";
const erp = "aaaaaaaa-0000-4000-8000-000000000002";
const crmLake = "bbbbbbbb-0000-4000-8000-000000000001";
const erpLake = "bbbbbbbb-0000-4000-8000-000000000002";
const targetPath = "g1/body:target.oneLake.path";
const shortcuts = [
  { name: "customer", path: "Tables", target: { type: "OneLake", oneLake: { workspaceId: erp, itemId: erpLake, path: "Tables/sales/customer" } } },
  { name: "orders", path: "Tables", target: { type: "OneLake", oneLake: { workspaceId: erp, itemId: erpLake, path: "Tables/dbo/orders" } } },
];

function service(calls, { tables = { dbo: ["customer"], sales: [] }, files = ["customer"] } = {}) {
  return async (address, init) => {
    const url = new URL(String(address));
    const method = init?.method ?? "GET";
    const body = init?.body === undefined ? undefined : JSON.parse(typeof init.body === "string" ? init.body : Buffer.from(init.body).toString("utf8"));
    calls.push({ method, host: url.host, path: url.pathname, query: Object.fromEntries(url.searchParams), body });
    if (method !== "GET") return json({ id: "ffffffff-0000-4000-8000-000000000009" }, 201);
    if (url.pathname === "/v1/workspaces") return json({ value: [{ id: crm, displayName: "CRM" }, { id: erp, displayName: "ERP" }] });
    if (url.pathname === `/v1/workspaces/${crm}/items`) return json({ value: [{ id: crmLake, displayName: "CRM_Silver", type: "Lakehouse" }] });
    if (url.pathname === `/v1/workspaces/${erp}/items`) return json({ value: [{ id: erpLake, displayName: "ERP_Silver", type: "Lakehouse" }] });
    if (url.pathname.endsWith("/kqlDatabases")) return json({ value: [{ id: crmLake, displayName: "CRM_Events", type: "KQLDatabase" }] });
    if (url.pathname.endsWith("/lakehouses")) return json({ value: [{ id: crmLake, displayName: "CRM_Silver", type: "Lakehouse", properties: { defaultSchema: "dbo" } }] });
    if (url.pathname.endsWith("/shortcuts")) return json({ value: shortcuts });
    if (url.pathname.endsWith("/unity-catalog/schemas")) return json({ schemas: Object.keys(tables).map((name) => ({ name, catalog_name: erpLake, full_name: `${erpLake}.${name}` })) });
    if (url.pathname.endsWith("/unity-catalog/tables")) {
      const schema = url.searchParams.get("schema_name");
      return json({ tables: (tables[schema] ?? []).map((name) => ({ name, catalog_name: erpLake, schema_name: schema, table_type: "EXTERNAL", storage_location: `https://onelake.dfs.fabric.microsoft.com/${erp}/${erpLake}/Tables/${schema}/${name}` })) });
    }
    if (url.host === "api.onelake.fabric.microsoft.com") return json({ paths: files.map((name) => ({ name: `${erpLake}/${name}`, isDirectory: "false", contentLength: "1" })) });
    return json({ error: { code: "NotStubbed" } }, 404);
  };
}

const reads = (calls) => calls.filter((call) => call.method === "GET");
const writes = (calls) => calls.filter((call) => call.method !== "GET");
const schemaReads = (calls) => reads(calls).filter((call) => call.path.endsWith("/unity-catalog/schemas"));
const tableReads = (calls) => reads(calls).filter((call) => call.path.endsWith("/unity-catalog/tables"));
const fileReads = (calls) => reads(calls).filter((call) => call.host === "api.onelake.fabric.microsoft.com");
const perLakehouse = {
  goal: { operations: ["fabric/378"] },
  answers: {
    "g1/path_parameters:workspaceId": { match: { displayName: "CRM" } },
    "g1/path_parameters:itemId": { match: { displayName: "CRM_Silver" } },
    "g1/body:name": { value: "customer" },
    "g1/body:target.oneLake.workspaceId": { match: { displayName: "ERP" } },
    "g1/body:target.oneLake.itemId": { set: "all" },
    [targetPath]: { match: { name: "customer" } },
  },
};

async function askedPerLakehouse(runtime, request = perLakehouse) {
  const first = await settledRun(runtime, request, signal);
  assert.equal(first.status, "needs_answer", JSON.stringify(first.error ?? null));
  assert.deepEqual(runQuestions(first).map((question) => question.ref), [targetPath]);
  const candidates = candidateRows(first, targetPath);
  assert.ok(candidates.length > 0);
  return { first, candidates };
}

async function pickedFile(runtime) {
  const { first, candidates } = await askedPerLakehouse(runtime);
  const file = candidates.find((candidate) => candidate.list.includes("onelake/72"));
  const picked = await settledRun(runtime, { run_id: first.run_id, answers: { [targetPath]: { token: file.token } } }, signal);
  return { first, picked };
}

function folderAsked(view) {
  assert.equal(view.status, "needs_answer", JSON.stringify(view.error ?? null));
  assert.equal(view.error.code, "default_unavailable");
  const [question] = runQuestions(view);
  assert.equal(question.ref, "g1/body:path");
  assert.match(question.ask, /was found in the list of onelake\/72/u);
}

const sentBodies = (view) => writeRows(view).map((write) => write.body);
const salesAndHistory = { tables: { dbo: [], sales: ["customer"], history: ["customer"] }, files: [] };
const namedLakehouse = {
  goal: { operations: ["fabric/378"] },
  answers: { ...perLakehouse.answers, "g1/body:target.oneLake.itemId": { match: { displayName: "ERP_Silver" } } },
};

async function pickedSalesTable(runtime) {
  const asked = await settledRun(runtime, namedLakehouse, signal);
  assert.equal(asked.status, "needs_answer", JSON.stringify(asked.error ?? null));
  assert.equal(asked.error.code, "several_matches");
  const candidates = candidateRows(asked, targetPath);
  assert.deepEqual(candidates.map((candidate) => candidate.id), ["Tables/sales/customer", "Tables/history/customer"]);
  const picked = await settledRun(runtime, { run_id: asked.run_id, answers: { [targetPath]: { token: candidates[0].token } } }, signal);
  assert.equal(picked.status, "needs_confirmation", JSON.stringify(picked.error ?? picked.questions ?? null));
  return picked;
}

async function reviewRechecked(runtime, runId) {
  await settledRun(runtime, { run_id: runId, status: true }, signal);
  await runtime.runner.idle();
  const rechecked = await settledRun(runtime, { run_id: runId, status: true }, signal);
  assert.equal(rechecked.status, "needs_confirmation", JSON.stringify(rechecked.error ?? rechecked.questions ?? null));
  return rechecked;
}

function salesTableSent(view) {
  assert.deepEqual(targetRows(view).filter((target) => target.ref === targetPath).map((target) => [target.id, target.chosen]), [["Tables/sales/customer", undefined]]);
  assert.deepEqual(sentBodies(view).map((body) => body.target.oneLake.path), ["Tables/sales/customer"]);
}

test("a Files record picked for one lakehouse of a set keeps its list after a restart: the folder is still asked, and the Files path is sent", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "pooled-restore-"));
  let restarted;
  t.after(async () => { await restarted?.close(); await rm(root, { recursive: true, force: true }); });
  const calls = [];
  const runtime = await corpusRuntime(t, service(calls), { runs_root: root });
  const { first, picked } = await pickedFile(runtime);
  folderAsked(picked);
  await runtime.close();
  restarted = await corpusRuntime(t, service(calls), { runs_root: root });
  const restored = await settledRun(restarted, { run_id: first.run_id, status: true }, signal);
  folderAsked(restored);
  const answered = await settledRun(restarted, { run_id: first.run_id, answers: { "g1/body:path": { value: "Files" } } }, signal);
  assert.equal(answered.status, "needs_confirmation", JSON.stringify(answered.error ?? answered.questions ?? null));
  assert.equal(answered.confirmation.defaulted, undefined);
  assert.deepEqual(sentBodies(answered).map((body) => [body.path, body.target.oneLake.path]), [["Files", "customer"]]);
});

test("a Files record picked for one lakehouse of a set is read again in the Files list alone when the review is rechecked", async (t) => {
  let clock = Date.now();
  t.mock.method(Date, "now", () => clock);
  const calls = [];
  const runtime = await corpusRuntime(t, service(calls));
  const { first, picked } = await pickedFile(runtime);
  folderAsked(picked);
  const pending = await settledRun(runtime, { run_id: first.run_id, answers: { "g1/body:path": { value: "Files" } } }, signal);
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.error ?? pending.questions ?? null));
  clock += limits.review_recheck_ms;
  const before = calls.length;
  const rechecked = await reviewRechecked(runtime, first.run_id);
  const again = calls.slice(before);
  assert.equal(fileReads(again).length, 1);
  assert.deepEqual([...tableReads(again), ...schemaReads(again)], []);
  assert.equal(rechecked.confirmation.defaulted, undefined);
  assert.deepEqual(sentBodies(rechecked).map((body) => [body.path, body.target.oneLake.path]), [["Files", "customer"]]);
});

test("an ID or a match answering a question over several lists is looked for in every list, the record is taken from its own list, and a match no list fits is refused as the plan refuses it", async (t) => {
  for (const answer of [{ id: "raw/customer" }, { match: { name: "raw/customer" } }]) {
    const calls = [];
    const runtime = await corpusRuntime(t, service(calls, { files: ["customer", "raw/customer"] }));
    const { first, candidates } = await askedPerLakehouse(runtime);
    assert.equal(candidates.length, 3);
    const answered = await settledRun(runtime, { run_id: first.run_id, answers: { [targetPath]: answer } }, signal);
    folderAsked(answered);
    const done = await settledRun(runtime, { run_id: first.run_id, answers: { "g1/body:path": { value: "Files" } } }, signal);
    assert.equal(done.status, "needs_confirmation", JSON.stringify(done.error ?? done.questions ?? null));
    assert.deepEqual(sentBodies(done).map((body) => body.target.oneLake.path), ["raw/customer"], JSON.stringify(answer));
  }
  const runtime = await corpusRuntime(t, service([], { files: ["customer", "raw/customer"] }));
  const { first } = await askedPerLakehouse(runtime);
  const unheld = { [targetPath]: { match: { colour: "red" } } };
  const caught = (promise) => promise.then(() => undefined, (error) => error);
  const refused = await caught(settledRun(runtime, { run_id: first.run_id, answers: unheld }, signal));
  const planned = await caught(operationHandlers.operation_plan(runtime, { ...perLakehouse, answers: { ...perLakehouse.answers, ...unheld } }, signal));
  assert.equal(refused?.code, "answer_form_invalid");
  assert.deepEqual([refused.code, refused.message], [planned?.code, planned?.message]);
});

test("each element of a bulk shortcut searches its own lists at run time: a table found through the schemas, a folder in the Files list", async (t) => {
  const calls = [];
  const runtime = await corpusRuntime(t, service(calls, { tables: { dbo: [], sales: ["customer"] }, files: ["landing"] }));
  const request = {
    goal: { operations: ["fabric/379"] },
    answers: {
      "g1/path_parameters:workspaceId": { id: crm }, "g1/path_parameters:itemId": { id: crmLake },
      "g1/body:createShortcutRequests[].path": { value: "Tables" }, "g1/body:createShortcutRequests[].name": { value: "linked" },
      "g1/body:createShortcutRequests[].target.oneLake.workspaceId": { id: erp }, "g1/body:createShortcutRequests[].target.oneLake.itemId": { id: erpLake },
      "g1/body:createShortcutRequests[].target.oneLake.path": { each: [{ match: { name: "customer" } }, { match: { name: "landing" } }] },
    },
  };
  const made = await operationHandlers.operation_plan(runtime, request, signal);
  assert.equal(made.runnable, true, JSON.stringify([made.questions, made.blocked]));
  const steps = stepEntries(await planOf(runtime, request));
  assert.deepEqual(steps.filter((step) => step.role === "search").map((step) => step.operation), ["onelake/62", "onelake/62"]);
  assert.deepEqual(steps.filter((step) => step.role === "lookup" && step.operation.startsWith("onelake/")).map((step) => step.operation).sort(), ["onelake/64", "onelake/64", "onelake/72", "onelake/72"]);
  const pending = await settledRun(runtime, request, signal);
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.error ?? pending.questions ?? null));
  assert.deepEqual(sentBodies(pending)[0].createShortcutRequests.map((entry) => entry.target.oneLake.path), ["Tables/sales/customer", "landing"]);
  assert.equal(schemaReads(calls).length, 1);
  assert.deepEqual(tableReads(calls).map((call) => call.query.schema_name), ["dbo", "sales"]);
  assert.equal(fileReads(calls).length, 1);
});

const targetConditions = {
  named: { "target.oneLake.workspaceId": { match: { displayName: "ERP" } }, "target.oneLake.itemId": { match: { displayName: "ERP_Silver" } } },
  given: { "target.oneLake.workspaceId": erp, "target.oneLake.itemId": erpLake },
};

test("a shortcut list filtered by a target table named without its schema searches the target item's schemas, with the item's ID as catalog, and keeps the shortcut whose table is found", async (t) => {
  for (const operation of ["fabric/377", "fabric/398"]) {
    for (const [form, target] of Object.entries(targetConditions)) {
      const label = `${operation} ${form}`;
      const calls = [];
      const runtime = await corpusRuntime(t, service(calls, { tables: { dbo: ["orders"], sales: ["customer"] } }));
      const item = operation === "fabric/377" ? "path_parameters:itemId" : "path_parameters:kqlDatabaseId";
      const request = {
        goal: { operations: [operation] },
        answers: { "g1/path_parameters:workspaceId": { id: crm }, [`g1/${item}`]: { id: crmLake }, "g1/list": { set: { where: { ...target, "target.oneLake.path": { match: { name: "customer" } } } } } },
      };
      const made = await operationHandlers.operation_plan(runtime, request, signal);
      assert.equal(made.runnable, true, JSON.stringify([label, made.questions, made.blocked]));
      const internal = await planOf(runtime, request);
      const steps = stepEntries(internal);
      const condition = "g1/list/where:target.oneLake.path";
      assert.deepEqual(steps.filter((step) => step.role === "search").map((step) => [step.step, step.operation]), [[`${condition}/query_parameters:schema_name`, "onelake/62"]], label);
      assert.deepEqual(steps.filter((step) => step.role === "condition" && step.operation === "onelake/64").map((step) => step.step), [condition], label);
      assert.deepEqual(internal.inputs.filter((entry) => entry.binding?.kind === "searched").map((entry) => [entry.ref, entry.binding.step]), [[`${condition}/query_parameters:schema_name`, `${condition}/query_parameters:schema_name`]], label);
      assert.equal(made.searched, undefined, label);
      const done = await settledRun(runtime, request, signal);
      assert.equal(done.status, "completed", JSON.stringify([label, done.error ?? done.questions ?? null]));
      assert.deepEqual(done.result.records.map((record) => record.name), ["customer"], label);
      assert.deepEqual(schemaReads(calls).map((call) => call.query.catalog_name), [erpLake], label);
      assert.deepEqual(tableReads(calls).map((call) => [call.query.catalog_name, call.query.schema_name]), [[erpLake, "dbo"], [erpLake, "sales"]], label);
    }
  }
});

test("a target table the search finds in several schemas, or in none, is decided per shortcut when the target item comes from each shortcut, naming the fits by their paths, and asked once when it is given", async (t) => {
  const several = { dbo: [], sales: ["customer"], staging: ["customer"] };
  const none = { dbo: ["orders"], sales: [] };
  const outcomes = [
    [several, "named", { status: "stopped", reason: "record_condition_ambiguous", named: ["Tables/sales/customer", "Tables/staging/customer"] }],
    [several, "given", { status: "needs_answer", reason: "several_matches", candidates: ["Tables/sales/customer", "Tables/staging/customer"] }],
    [none, "named", { status: "completed", records: [] }],
    [none, "given", { status: "needs_answer", reason: "no_match", candidates: ["Tables/dbo/orders"] }],
  ];
  for (const [tables, form, expected] of outcomes) {
    const calls = [];
    const runtime = await corpusRuntime(t, service(calls, { tables }));
    const request = {
      goal: { operations: ["fabric/377"] },
      answers: { "g1/path_parameters:workspaceId": { id: crm }, "g1/path_parameters:itemId": { id: crmLake }, "g1/list": { set: { where: { ...targetConditions[form], "target.oneLake.path": { match: { name: "customer" } } } } } },
    };
    const done = await settledRun(runtime, request, signal);
    const label = JSON.stringify([form, done.error ?? null]);
    assert.equal(done.status, expected.status, label);
    if (expected.reason !== undefined) assert.equal(done.error.code, expected.reason, label);
    if (expected.named !== undefined) assert.ok(done.error.message.endsWith(expected.named.join(runTexts.list_separator)), label);
    if (expected.records !== undefined) assert.deepEqual(done.result.records, expected.records, label);
    if (expected.candidates !== undefined) assert.deepEqual(runQuestions(done).map((question) => [question.ref, candidateRows(done, question.ref).map((candidate) => candidate.id)]), [["g1/list/where:target.oneLake.path", expected.candidates]], label);
    if (tables === several) assert.deepEqual(tableReads(calls).map((call) => call.query.schema_name), ["dbo", "sales", "staging"], label);
  }
});

test("a set over the target tables without a schema reads every schema's tables and sends a shortcut for each table found", async (t) => {
  const calls = [];
  const runtime = await corpusRuntime(t, service(calls, { tables: { dbo: ["orders"], sales: ["customer"] } }));
  const request = {
    goal: { operations: ["fabric/378"] },
    answers: {
      "g1/path_parameters:workspaceId": { id: crm }, "g1/path_parameters:itemId": { id: crmLake }, "g1/body:path": { value: "Tables" },
      "g1/body:name": { from_record: { set: targetPath, member: "name" } },
      "g1/body:target.oneLake.workspaceId": { id: erp }, "g1/body:target.oneLake.itemId": { id: erpLake },
      [targetPath]: { set: { where: { table_type: "EXTERNAL" } } },
    },
  };
  const made = await operationHandlers.operation_plan(runtime, request, signal);
  assert.equal(made.runnable, true, JSON.stringify([made.questions, made.blocked]));
  const pending = await settledRun(runtime, request, signal);
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.error ?? pending.questions ?? null));
  assert.deepEqual(sentBodies(pending).map((body) => [body.name, body.target.oneLake.path]).sort(), [["customer", "Tables/sales/customer"], ["orders", "Tables/dbo/orders"]]);
  assert.equal(schemaReads(calls).length, 1);
  assert.deepEqual(tableReads(calls).map((call) => call.query.schema_name), ["dbo", "sales"]);
});

test("a table picked by token among the fits of a name searched in every schema and every list is one target of the confirmation, marked chosen", async (t) => {
  const runtime = await corpusRuntime(t, service([], salesAndHistory));
  salesTableSent(await pickedSalesTable(runtime));
});

test("a plan for a table answered by token does not describe the search that found it, while the same plan answered by name does", async (t) => {
  const runtime = await corpusRuntime(t, service([], salesAndHistory));
  const asked = await settledRun(runtime, namedLakehouse, signal);
  const [{ token }] = candidateRows(asked, targetPath);
  const searched = await operationHandlers.operation_plan(runtime, namedLakehouse, signal);
  const named = await planOf(runtime, namedLakehouse);
  assert.ok(named.inputs.some((entry) => entry.binding?.kind === "searched" && entry.ref.startsWith(targetPath)));
  const request = { ...namedLakehouse, answers: { ...namedLakehouse.answers, [targetPath]: { token }, [`${targetPath}/list:`]: { branch: "onelake/64 response:tables[]" } } };
  const answered = await operationHandlers.operation_plan(runtime, request, signal);
  assert.deepEqual(stepEntries(await planOf(runtime, request)).filter((step) => step.role === "search").map((step) => step.step), [`${targetPath}/query_parameters:schema_name`]);
  assert.deepEqual([searched.searched, answered.searched], [undefined, undefined]);
});

test("a table picked by token for a target lakehouse named by a match is searched again in its schemas with that lakehouse when the review is rechecked, and the picked path is sent", async (t) => {
  let clock = Date.now();
  t.mock.method(Date, "now", () => clock);
  const calls = [];
  const runtime = await corpusRuntime(t, service(calls, salesAndHistory));
  const picked = await pickedSalesTable(runtime);
  clock += limits.review_recheck_ms;
  const before = calls.length;
  const rechecked = await reviewRechecked(runtime, picked.run_id);
  const again = calls.slice(before);
  assert.deepEqual(tableReads(again).map((call) => [call.query.catalog_name, call.query.schema_name]), [[erpLake, "dbo"], [erpLake, "sales"], [erpLake, "history"]]);
  assert.deepEqual([schemaReads(again).length, fileReads(again).length], [1, 0]);
  salesTableSent(rechecked);
});

test("a table picked by token for a target lakehouse named by a match is checked again after a restart, and the picked path is sent", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "pooled-named-restore-"));
  let restarted;
  t.after(async () => { await restarted?.close(); await rm(root, { recursive: true, force: true }); });
  const calls = [];
  const runtime = await corpusRuntime(t, service(calls, salesAndHistory), { runs_root: root });
  const picked = await pickedSalesTable(runtime);
  await runtime.close();
  restarted = await corpusRuntime(t, service(calls, salesAndHistory), { runs_root: root });
  const before = calls.length;
  const restored = await reviewRechecked(restarted, picked.run_id);
  assert.deepEqual(tableReads(calls.slice(before)).map((call) => call.query.schema_name), ["dbo", "sales", "history"]);
  salesTableSent(restored);
});

test("a table picked from a schema other than dbo for one lakehouse of a set is found again in its own schema when the review is rechecked, after dbo is read first", async (t) => {
  let clock = Date.now();
  t.mock.method(Date, "now", () => clock);
  const calls = [];
  const runtime = await corpusRuntime(t, service(calls, salesAndHistory));
  const { first, candidates } = await askedPerLakehouse(runtime);
  const sales = candidates.find((candidate) => candidate.id === "Tables/sales/customer");
  const pending = await settledRun(runtime, { run_id: first.run_id, answers: { [targetPath]: { token: sales.token } } }, signal);
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.error ?? pending.questions ?? null));
  clock += limits.review_recheck_ms;
  const before = calls.length;
  const rechecked = await reviewRechecked(runtime, first.run_id);
  const again = calls.slice(before);
  assert.deepEqual(tableReads(again).map((call) => call.query.schema_name), ["dbo", "sales", "history"]);
  assert.equal(schemaReads(again).length, 1);
  assert.deepEqual(sentBodies(rechecked).map((body) => body.target.oneLake.path), ["Tables/sales/customer"]);
});

test("each table named for a new semantic model takes its own dbo-first search: one in dbo and history is the dbo table, one only in sales is found through the schemas", async (t) => {
  const calls = [];
  const runtime = await corpusRuntime(t, service(calls, { tables: { dbo: ["customer"], history: ["customer"], sales: ["orders"] } }));
  const tablesRef = "g1/body:creationPayload.oneLakeTables";
  const request = {
    goal: { operations: ["fabric/581"] },
    answers: {
      "g1/path_parameters:workspaceId": { id: crm }, "g1/body:displayName": { value: "Sales model" },
      [tablesRef]: { each: [{ match: { name: "customer" } }, { match: { name: "orders" } }] },
      [`${tablesRef}/path_parameters:workspace`]: { id: erp }, [`${tablesRef}/path_parameters:item`]: { id: erpLake },
    },
  };
  const made = await operationHandlers.operation_plan(runtime, request, signal);
  assert.equal(made.runnable, true, JSON.stringify([made.questions, made.blocked]));
  const pending = await settledRun(runtime, request, signal);
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.error ?? pending.questions ?? null));
  const location = (schema, name) => `https://onelake.dfs.fabric.microsoft.com/${erp}/${erpLake}/Tables/${schema}/${name}`;
  assert.deepEqual(sentBodies(pending)[0].creationPayload.oneLakeTables, [location("dbo", "customer"), location("sales", "orders")]);
  assert.deepEqual(tableReads(calls).map((call) => call.query.schema_name), ["dbo", "history", "sales"]);
  assert.equal(schemaReads(calls).length, 1);
});
