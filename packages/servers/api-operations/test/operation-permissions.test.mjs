import assert from "node:assert/strict";
import test from "node:test";
import { satisfiesScopes } from "@spotultra/server-core";
import { requiredScopes, scopeAdvice } from "../../../server-core/dist/src/execution/scopes.js";
import { operationHandlers } from "../dist/src/server/operations.js";
import { corpusRuntime, json, readCorpusJson, signal } from "./support/corpus.mjs";
import { guid } from "./support/builders.mjs";

const permissions = id => readCorpusJson(id, "execution-identity.json").delegated_scopes;
const allowed = (id, grant) => satisfiesScopes(permissions(id), grant);
const allowedFor = (id, grant, values) => {
  const required = requiredScopes({ delegated_scopes: permissions(id) }, 403, values);
  return Object.keys(required).length === 0 || scopeAdvice(required, grant).scope_requirements_met === true;
};

test("scope combinations preserve every AND and OR group including compound alternatives", () => {
  assert.equal(allowed("fabric/153", ["Workspace.ReadWrite.All"]), false);
  assert.equal(allowed("fabric/153", ["Capacity.ReadWrite.All", "Workspace.ReadWrite.All"]), true);
  assert.equal(allowed("fabric/212", ["DataPipeline.Execute.All", "Item.Execute.All"]), false);
  assert.equal(allowed("fabric/212", ["Item.Execute.All", "DataPipeline.ReadWrite.All"]), true);
  assert.equal(allowed("power-bi/206", ["Report.ReadWrite.All"]), true);
  assert.equal(allowed("power-bi/206", ["Report.Read.All"]), false);
  assert.equal(allowed("power-bi/206", ["Report.Read.All", "Dataset.Read.All"]), true);
  assert.equal(allowed("microsoft-graph/1", ["https://graph.microsoft.com/user.readbasic.all"]), true);
});

test("conditions distinguish presence, nonempty lists, item types, and opaque inputs", () => {
  assert.equal(allowedFor("power-bi/4", ["Dataset.Read.All"], {}), true);
  assert.equal(allowedFor("power-bi/4", ["Dataset.Read.All"], { "body:reports": [] }), true);
  assert.equal(allowedFor("power-bi/4", ["Dataset.Read.All"], { "body:targetWorkspaces": [{}] }), false);
  assert.equal(allowedFor("power-bi/4", ["Dataset.Read.All", "Report.Read.All"], { "body:reports": [{ id: guid(2) }] }), true);
  assert.equal(allowedFor("power-bi/4", ["Dataset.Read.All", "Report.Read.All"], { "body:reports": [{}, { allowEdit: true }] }), false);
  assert.equal(allowedFor("power-bi/208", ["Dataset.Read.All", "Report.Read.All"], { "body:allowSaveAs": false }), false);
  assert.equal(allowedFor("fabric/837", ["Item.Read.All"], { "body:scopeType": "Tenant" }), true);
  assert.equal(allowedFor("fabric/838", ["Item.Read.All"], { "body:scopeType": "Capacity" }), false);
  assert.equal(allowedFor("fabric/443", ["Item.ReadWrite.All"], { "body:properties.autoSync": "Enabled" }), false);
  assert.equal(allowedFor("fabric/446", ["Item.ReadWrite.All"], {}), false);
  assert.equal(allowedFor("fabric/344", ["Notebook.ReadWrite.All"], { "body:type": "Notebook" }), true);
  assert.equal(allowedFor("fabric/344", ["Notebook.ReadWrite.All"], { "body:type": "Warehouse" }), false);
  assert.equal(allowedFor("fabric/350", ["Notebook.ReadWrite.All"], {}), false);
  assert.equal(allowed("fabric/350", ["Item.Read.All"]), true);
});

test("the catalog describes permissions and 403 advice distinguishes granted alternatives from missing groups", async t => {
  let grant = ["Workspace.Read.All"];
  const api = await corpusRuntime(t, () => json({ errorCode: "InsufficientScopes" }, 403), {
    credentials: { acquire: async () => "test", granted: async () => grant },
  });
  const id = "fabric/343";
  const described = await operationHandlers.operation_describe(api, { id });
  assert.deepEqual(described.delegated_scopes, permissions(id));
  const call = (id, input) => operationHandlers.operation_call(api, { id, input }, signal);
  const input = { "path:workspaceId": guid(1) };
  const first = await call(id, input);
  assert.equal(first.http_status, 403);
  assert.equal(first.scope_requirements_met, true);
  assert.deepEqual([first.missing_scope_groups, first.not_granted, first.granted_scopes, first.required_scopes, first.scope_requirements], [undefined, undefined, undefined, undefined, undefined]);
  assert.match(first.scope_hint, /meets the documented/u);
  grant = ["Workspace.ReadWrite.All"];
  const partial = await call("fabric/153", { ...input, "body:capacityId": guid(2) });
  assert.equal(partial.scope_requirements_met, false, JSON.stringify(partial));
  assert.deepEqual(partial.missing_scope_groups, [["Capacity.ReadWrite.All"]]);
  const item = await call("fabric/350", { ...input, "path:itemId": guid(2) });
  assert.equal(item.scope_requirements_met, null);
  assert.deepEqual(item.required_scopes, ["Item.Read.All", "Item.ReadWrite.All"]);
  assert.ok(item.scope_requirements.all_of[0].any_of.includes("{itemType}.Read.All"));
  assert.deepEqual(item.missing_scope_groups, []);
  grant = undefined;
  assert.match((await call(id, input)).scope_hint, /could not be checked/u);
});

test("active conditional requirements follow the actual request without sending input values back", async t => {
  const api = await corpusRuntime(t, () => json({ errorCode: "InsufficientScopes" }, 403), {
    credentials: { acquire: async () => "test", granted: async () => ["Dataset.Read.All"] },
  });
  const id = "power-bi/4";
  const call = input => operationHandlers.operation_call(api, { id, input }, signal);
  const dataset = { "body:datasets": [{ id: guid(3) }] };
  const base = await call(dataset);
  assert.equal(base.scope_requirements_met, true, JSON.stringify(base));
  const extra = await call({ ...dataset, "body:reports": [{ id: guid(2), allowEdit: true }] });
  assert.equal(extra.scope_requirements_met, false, JSON.stringify(extra));
  assert.ok(extra.missing_scope_groups.some(group => group.length === 1 && group[0] === "Report.ReadWrite.All"));
  assert.ok(!JSON.stringify(extra.scope_requirements).includes(guid(2)));
});

test("a sign-in without named permissions points to the account's own access, not to a missing scope", async t => {
  const api = await corpusRuntime(t, () => json({ errorCode: "InsufficientPrivileges" }, 403), {
    credentials: { acquire: async () => "test", granted: async () => "unnamed" },
  });
  const refused = await operationHandlers.operation_call(api, { id: "fabric/343", input: { "path:workspaceId": guid(1) } }, signal);
  assert.equal(refused.http_status, 403);
  assert.match(refused.scope_hint, /workspace role.*InsufficientPrivileges/u);
  assert.doesNotMatch(refused.scope_hint, /signing in again|setup step/u);
  assert.deepEqual([refused.not_granted, refused.missing_scope_groups, refused.scope_requirements_met], [undefined, undefined, undefined]);
});
