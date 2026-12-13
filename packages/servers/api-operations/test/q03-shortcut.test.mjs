import assert from "node:assert/strict";
import test from "node:test";
import { operationHandlers } from "../dist/src/server/operations.js";
import { corpusRuntime, json, signal } from "./support/corpus.mjs";
import { settledRun } from "./support/runs.mjs";
import { stepEntries } from "./support/plan-groups.mjs";

const crmWorkspace = "aaaaaaaa-0000-4000-8000-000000000001";
const erpWorkspace = "aaaaaaaa-0000-4000-8000-000000000002";
const crmLakehouse = "bbbbbbbb-0000-4000-8000-000000000001";
const erpLakehouse = "bbbbbbbb-0000-4000-8000-000000000002";
const goal = { operations: ["fabric/378"] };
const answers = {
  "g1/path_parameters:workspaceId": { match: { displayName: "CRM Data Products [Dev]" } },
  "g1/path_parameters:itemId": { match: { displayName: "CRM_Silver" } },
  "g1/body:path": { value: "Tables" },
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
    if (method !== "GET") return json({ name: "customer", path: "Tables", target: { oneLake: { workspaceId: erpWorkspace, itemId: erpLakehouse, path: "Tables/dbo/customer" } } }, 201);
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
  assert.deepEqual(writes[0].body.target, { oneLake: { workspaceId: erpWorkspace, itemId: erpLakehouse, path: "Tables/dbo/customer" } });
  assert.equal(calls.filter((call) => call.path === "/v1/workspaces").length, 1);
  assert.equal(calls.length, 5);
});
