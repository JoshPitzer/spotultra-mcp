import assert from "node:assert/strict";
import test from "node:test";
import { readCorpusJson, requireCorpus } from "../../../test/support/corpus.mjs";
import { requiredScopes, satisfiesScopes, scopeAdvice } from "../dist/src/execution/scopes.js";

requireCorpus();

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
  assert.equal(allowedFor("power-bi/4", ["Dataset.Read.All", "Report.Read.All"], { "body:reports": [{ id: "00000000-0000-4000-8000-000000000002" }] }), true);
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
