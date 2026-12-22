import { copyServiceDiagnostics } from "../../../../test/support/diagnostics-fixture.mjs";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { catalogConfig } from "@spotultra/server-core";
import { rulesDocument as rules } from "./fixtures/rules.mjs";
import { writeFixtureOperation, writeCorpusFile as write, writeDimensionLabels } from "./support/synthetic-corpus.mjs";
import { createApiOperationsRuntime } from "../dist/src/runtime.js";
import { operationHandlers } from "../dist/src/server/operations.js";
import { connectApiOperations, decodeToolText } from "./support/public-api.mjs";

const settings = catalogConfig.search.dimensions;
const notUsed = catalogConfig.search.texts.not_used;
const context = { tenant_id: "11111111-2222-4333-8444-555555555555", account_id: "tester" };
const signal = new AbortController().signal;
const user = { part: "whole", parent: null, selection: null, access: "user" };
const listReports = { ...user, action: "list", resource: "report", scope: "workspace" };
const reportPath = "/v1/workspaces/{workspaceId}/reports";
const operations = {
  "1": { name: "Workspaces_List", path: "/v1/workspaces", capability: "workspaces/workspace/list", labels: [{ ...user, action: "list", resource: "workspace", scope: "tenant" }, { ...user, action: "list", resource: "workspace", scope: "tenant" }] },
  "2": { name: "Admin_ListWorkspaces", path: "/v1/admin/workspaces", capability: "workspaces/admin-workspace/list", labels: [{ ...user, action: "list", resource: "workspace", scope: "tenant", access: "tenant admin" }, { ...user, action: "list", resource: "workspace", scope: "tenant", access: "tenant admin" }] },
  "3": { name: "Reports_List", path: reportPath, capability: "reports/report/list", labels: [listReports, listReports] },
  "4": { name: "Reports_GetDefinition", method: "POST", path: `${reportPath}/{reportId}/getDefinition`, capability: "reports/report/get-definition", labels: [{ ...listReports, action: "get", part: "definition" }, { ...listReports, action: "get", part: "definition" }, { ...listReports, action: "export", part: "definition" }] },
  "5": { name: "Reports_Export", method: "POST", path: `${reportPath}/{reportId}/export`, capability: "reports/report/export", labels: [{ ...listReports, action: "export" }, { ...listReports, action: "export" }, { ...listReports, action: "get" }] },
  "6": { name: "Reports_ListOld", path: "/v1/workspaces/{workspaceId}/oldReports", capability: "reports/old-report/list", labels: [{ ...listReports, selection: "old" }], deprecated: { retires_on: null, evidence: "Microsoft deprecated it.", replaced_by: [{ operation: "fabric/3" }] } },
  "7": { name: "Reports_ListRetired", path: "/v1/workspaces/{workspaceId}/retiredReports", capability: "reports/retired-report/list", labels: [listReports], retired: { removed_on: "2026-10-01", evidence: "Removed.", replaced_by: [{ operation: "fabric/3" }] } },
  "8": { name: "Reports_ListUnlabelled", path: "/v1/workspaces/{workspaceId}/unlabelledReports", capability: "reports/report/list", labels: [] },
  "9": { name: "Capacities_List", path: "/v1/capacities", capability: "capacities/capacity/list", labels: [{ ...user, action: "list", resource: "capacity", scope: "tenant" }] },
  "11": { name: "Users_AddInGroup", method: "POST", path: "/v1/workspaces/{workspaceId}/semanticModels/{semanticModelId}/users", capability: "semantic-models/user/add", labels: [{ ...user, action: "add", resource: "user", parent: "semantic model", scope: "workspace" }] },
  "12": { name: "Users_AddInMyWorkspace", method: "POST", path: "/v1/semanticModels/{semanticModelId}/users", capability: "semantic-models/user/add-own", labels: [{ ...user, action: "add", resource: "user", parent: "semantic model", scope: "my workspace" }, { ...user, action: "add", resource: "user", parent: "semantic model", scope: "tenant" }] },
  "10": { name: "Refreshes_List", path: "/v1/workspaces/{workspaceId}/semanticModels/{semanticModelId}/refreshes", capability: "semantic-models/refresh/list", labels: [{ ...user, action: "list", resource: "refresh", parent: "semantic model", scope: "workspace" }] },
};

async function corpus(t) {
  const root = await mkdtemp(join(tmpdir(), "dimension-corpus-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const marks = (operation) => ({ ...(operation.deprecated === undefined ? {} : { deprecated: operation.deprecated }), ...(operation.retired === undefined ? {} : { retired: operation.retired }) });
  await write(root, "index.json", { ids: { fabric: Object.fromEntries(Object.entries(operations).map(([id, operation]) => [id, { path: "spec.json", last_updated: "2026-01-01T00:00:00Z", ...marks(operation) }])) } });
  for (const [id, operation] of Object.entries(operations)) {
    await writeFixtureOperation(root, `fabric/${id}`, {
      document: "operation-contract", plane: "Fabric", spotultra_id: id, operation: operation.name, method: operation.method ?? "GET", path: operation.path, host: "api.fabric.microsoft.com", execution_identity: "either",
      response: { variants: [{ status: 200, lifecycle: { kind: "terminal" }, root: { type: "object" }, members: [{ name: "id", type: "string", always_present: true }] }] },
    });
    await write(root, `fabric/${id}/operation-contract/operation-contract-value-directory.json`, { document: "operation-contract-value-directory", plane: "Fabric", spotultra_id: id, members: [] });
    await write(root, `fabric/${id}/what-it-does.md`, `---\ncapability: ${operation.capability}\npath: ${operation.path}\n---\n\n## What it does\n\nLists or reads reports (${operation.name}).\n`);
    await writeDimensionLabels(root, `fabric/${id}`, operation.labels);
  }
  await write(root, "fabric/8/dimensions/01.json", { plane: "fabric", id: "8", confidence: 9, values: listReports, problems: [], written_at: "2026-12-12T00:00:00+00:00" });
  await write(root, "fabric/3/dimensions/01.json", { plane: "fabric", id: "3", confidence: 9, values: { ...listReports, resource: "unindexedthing" }, problems: [], written_at: "2026-12-12T00:00:00+00:00" });
  await copyServiceDiagnostics(root);
  await write(root, "planning/value-source-rules.json", rules());
  await write(root, "enum/1/enum.json", { id: 1, type: "string", closed: true, values: ["a"] });
  return root;
}

async function runtimeOf(t) {
  const downloads = await mkdtemp(join(tmpdir(), "dimension-downloads-"));
  t.after(() => rm(downloads, { recursive: true, force: true }));
  const runtime = await createApiOperationsRuntime({ corpus_root: await corpus(t), downloads_root: downloads, invocation: async () => context, credentials: { acquire: async () => "test-token" }, fetch: async () => new Response("{}", { status: 200, headers: { "content-type": "application/json" } }) });
  t.after(() => runtime.close());
  return runtime;
}

async function searcher(t) {
  const runtime = await runtimeOf(t);
  return (request) => operationHandlers.operation_search(runtime, request, signal);
}

const idsOf = (items) => Array.isArray(items) ? items.map((item) => item.id) : items.rows.map((row) => row[items.columns.indexOf("id")]);
const ids = (found) => idsOf(found.items);
const workspaces = (access) => ["list", "workspace", "whole", null, "tenant", null, access];
const reports = (overrides = {}) => settings.names.map((name, index) => Object.hasOwn(overrides, name) ? overrides[name] : ["list", "report", "whole", null, "workspace", null, "user"][index]);
const listShape = /^dimensions must be a list of exactly 7 values, each text or null, in this order: action, resource, part, parent, scope, selection, access\.$/u;

test("the seven positions are read in the configured order, action through access", () => {
  assert.deepEqual(settings.names, ["action", "resource", "part", "parent", "scope", "selection", "access"]);
});

test("all seven values rank the operation holding every value first, and changing one value flips the order", async (t) => {
  const search = await searcher(t);
  const admin = await search({ dimensions: workspaces("tenant admin") });
  assert.deepEqual(ids(admin), ["fabric/2", "fabric/1"]);
  assert.deepEqual(admin.dimensions, { action: "list", resource: "workspace", part: "whole", parent: null, scope: "tenant", selection: null, access: "tenant admin" });
  assert.equal(Object.hasOwn(admin, "values_in_no_operation"), false);
  assert.deepEqual(ids(await search({ dimensions: workspaces("user") })), ["fabric/1", "fabric/2"]);
});

test("the reply echoes each position under its dimension name, in order", async (t) => {
  const search = await searcher(t);
  const given = ["assign to capacity", "report", "definition", "semantic model", "my workspace", "modified since", "capacity admin"];
  const found = await search({ dimensions: given });
  assert.deepEqual(Object.keys(found.dimensions), settings.names);
  assert.deepEqual(Object.values(found.dimensions), given);
});

test("a value is matched against the dimension of its position, so the same words in swapped positions search differently", async (t) => {
  const search = await searcher(t);
  const swapped = await search({ dimensions: ["list", "tenant", "whole", null, "workspace", null, "user"] });
  assert.equal(swapped.dimensions.resource, "tenant");
  assert.equal(swapped.dimensions.scope, "workspace");
  assert.deepEqual(swapped.values_in_no_operation, [{ dimension: "resource", value: "tenant" }]);
  assert.deepEqual(ids(swapped).slice(0, 1), ["fabric/3"]);
  assert.deepEqual(ids(await search({ dimensions: workspaces("user") })).slice(0, 1), ["fabric/1"]);
  for (const [index, name] of settings.names.entries()) {
    const given = workspaces("user").map((value, at) => at === index ? "zebra" : value);
    const found = await search({ dimensions: given });
    assert.deepEqual(found.values_in_no_operation, [{ dimension: name, value: "zebra" }], name);
  }
});

test("null or text is accepted in every position: null is echoed as null and text as given", async (t) => {
  const search = await searcher(t);
  const text = ["list", "workspace", "whole", "gateway", "tenant", "recursive", "user"];
  for (const [index, name] of settings.names.entries()) {
    const found = await search({ dimensions: text.map((value, at) => at === index ? null : value) });
    assert.equal(found.dimensions[name], null, name);
    assert.deepEqual(Object.entries(found.dimensions).filter(([key]) => key !== name).map(([, value]) => value), text.filter((_, at) => at !== index), name);
  }
  assert.deepEqual(Object.values((await search({ dimensions: text })).dimensions), text);
});

test("values are trimmed, compared without case or plural, and echoed trimmed", async (t) => {
  const search = await searcher(t);
  const found = await search({ dimensions: [" List ", "Workspaces", "Whole", null, "Tenant", null, "Tenant Admins"] });
  assert.deepEqual(ids(found).slice(0, 2), ["fabric/2", "fabric/1"]);
  assert.deepEqual(found.dimensions, { action: "List", resource: "Workspaces", part: "Whole", parent: null, scope: "Tenant", selection: null, access: "Tenant Admins" });
});

test("each dimension scores its best Dice match against the operation's phrases, so a partial or plural value still ranks its operation first", async (t) => {
  const search = await searcher(t);
  assert.deepEqual(ids(await search({ dimensions: reports({ action: "get", part: "definition" }) })).slice(0, 1), ["fabric/4"]);
  assert.deepEqual(ids(await search({ dimensions: reports({ action: "export", part: "definition" }) })).slice(0, 1), ["fabric/4"]);
  const half = await search({ dimensions: reports({ action: "get", part: "definition file" }) });
  assert.deepEqual(ids(half).slice(0, 1), ["fabric/4"]);
  assert.equal(Object.hasOwn(half, "values_in_no_operation"), false);
  const plural = await search({ dimensions: reports({ action: "get", part: "definitions" }) });
  assert.deepEqual(ids(plural), ids(await search({ dimensions: reports({ action: "get", part: "definition" }) })));
});

test("an operation with several phrases for a dimension matches fully on any one of them", async (t) => {
  const search = await searcher(t);
  const both = await search({ dimensions: reports({ action: "export" }) });
  const one = await search({ dimensions: reports({ action: "get" }) });
  assert.ok(ids(both).includes("fabric/4") && ids(both).includes("fabric/5"));
  assert.ok(ids(one).includes("fabric/4") && ids(one).includes("fabric/5"));
});

test("phrases stay whole, so a value matches its exact phrase better than a longer phrase containing it", async (t) => {
  const search = await searcher(t);
  const added = (scope) => ["add", "user", "whole", "semantic model", scope, null, "user"];
  assert.deepEqual(ids(await search({ dimensions: added("workspace") })).slice(0, 2), ["fabric/11", "fabric/12"]);
  assert.deepEqual(ids(await search({ dimensions: added("my workspace") })).slice(0, 2), ["fabric/12", "fabric/11"]);
  assert.deepEqual(ids(await search({ dimensions: added("tenant") })).slice(0, 1), ["fabric/12"]);
});

test("each dimension counts by its weight, and operations scoring below the admission share of the best score are left out", async (t) => {
  const search = await searcher(t);
  assert.deepEqual(Object.keys(settings.weights), settings.names);
  assert.deepEqual(Object.values(settings.weights), [0.25, 0.3, 0.05, 0.1, 0.2, 0.05, 0.05]);
  assert.equal(settings.admission_share, 0.8);
  const found = await search({ dimensions: reports() });
  assert.deepEqual(ids(found), ["fabric/3", "fabric/7"]);
  assert.equal(found.total, 2);
  assert.deepEqual(ids(await search({ dimensions: reports({ action: "export" }) })).slice(0, 2), ["fabric/5", "fabric/4"]);
});

test("null matches only operations whose entry holds null, and the text null is an ordinary word", async (t) => {
  const search = await searcher(t);
  const parent = (value) => ["list", "refresh", "whole", value, "workspace", null, "user"];
  assert.deepEqual(ids(await search({ dimensions: parent("semantic model") })), ["fabric/10"]);
  const empty = await search({ dimensions: parent(null) });
  assert.deepEqual(ids(empty), ["fabric/10"]);
  assert.equal(Object.hasOwn(empty, "values_in_no_operation"), false);
  const text = await search({ dimensions: parent("null") });
  assert.deepEqual(text.values_in_no_operation, [{ dimension: "parent", value: "null" }]);
  assert.deepEqual(ids(text).slice(0, 1), ["fabric/10"]);
});

test("a value no eligible operation holds is reported with its dimension, and the other values still search", async (t) => {
  const search = await searcher(t);
  const found = await search({ dimensions: ["list", "zebra", "whole", null, "tenant", null, "user"] });
  assert.deepEqual(found.values_in_no_operation, [{ dimension: "resource", value: "zebra" }]);
  assert.ok(ids(found).includes("fabric/1"));
  const filtered = await search({ dimensions: ["list", "capacity", "whole", null, "tenant", null, "user"], domain: "reports" });
  assert.deepEqual(filtered.values_in_no_operation, [{ dimension: "resource", value: "capacity" }, { dimension: "scope", value: "tenant" }]);
  assert.equal(ids(filtered).includes("fabric/9"), false);
});

test("a blank, wordless or non-text value is left out of the search and explained, and the other dimensions still rank", async (t) => {
  const search = await searcher(t);
  const full = await search({ dimensions: workspaces("tenant admin") });
  for (const [index, name] of settings.names.entries()) {
    for (const wrong of ["", " \t ", "-", "?!", 5, true, ["x"], { x: "y" }]) {
      const dimensions = workspaces("tenant admin").map((value, at) => at === index ? wrong : value);
      const found = await search({ dimensions });
      assert.deepEqual(found.values_not_used, [{ dimension: name, value: wrong, says: notUsed }], `${name} ${JSON.stringify(wrong)}`);
      assert.ok(ids(found).slice(0, 2).includes(ids(full)[0]), `${name} ${JSON.stringify(wrong)}`);
      assert.equal(Object.hasOwn(found.dimensions, name), true);
    }
  }
  const none = await search({ dimensions: ["", "-", " ", "?", "", "", "!"] });
  assert.equal(none.total, 0);
  assert.equal(none.values_not_used.length, 7);
});

test("a list of the wrong length or anything but a list is refused with the seven positions", async (t) => {
  const search = await searcher(t);
  for (const dimensions of [[], workspaces("user").slice(0, 6), [...workspaces("user"), "extra"], { action: "list", resource: "workspace" }, "list workspaces", 7, null]) {
    await assert.rejects(search({ dimensions }), (error) => { assert.equal(error.code, "api_input_invalid"); assert.match(error.message, listShape); return true; });
  }
});

test("through the MCP server, the schema refuses a list of 8 or 6, a key-value object and a number in the list, blank text is left out and explained, and a valid list is accepted", async (t) => {
  const client = await connectApiOperations(t, await runtimeOf(t), { name: "dimension-search-test", version: "0.0.0" });
  const call = (dimensions) => client.callTool({ name: "operation_search", arguments: { dimensions } });
  const valid = reports();
  for (const dimensions of [[...valid, "extra"], valid.slice(0, 6), { action: "list", resource: "report" }, ["list", 5, "whole", null, "workspace", null, "user"], "list reports"]) {
    const reply = await call(dimensions);
    assert.equal(reply.isError, true, JSON.stringify(dimensions));
    assert.match(reply.content[0].text, /^Input validation error: .*data\/dimensions/u);
  }
  const blank = await call(reports({ scope: " " }));
  assert.notEqual(blank.isError, true);
  assert.deepEqual(decodeToolText(blank).values_not_used.map((value) => value.dimension), ["scope"]);
  assert.deepEqual(ids(decodeToolText(blank)).slice(0, 1), ["fabric/3"]);
  const found = decodeToolText(await call(valid));
  assert.deepEqual(ids(found).slice(0, 1), ["fabric/3"]);
  assert.deepEqual(found.dimensions, Object.fromEntries(settings.names.map((name, index) => [name, valid[index]])));
});

test("without dimensions, every eligible operation is listed in catalog order, so a path lookup works", async (t) => {
  const search = await searcher(t);
  const byPath = await search({ method: "GET", path: "/v1/workspaces/{}/reports" });
  assert.deepEqual(ids(byPath), ["fabric/3"]);
  assert.equal(Object.hasOwn(byPath, "dimensions"), false);
  assert.equal(Object.hasOwn(byPath, "values_in_no_operation"), false);
  const all = await search({});
  assert.deepEqual(ids(all), ["fabric/1", "fabric/2", "fabric/3", "fabric/4", "fabric/5", "fabric/8", "fabric/9", "fabric/10", "fabric/11", "fabric/12", "fabric/7"]);
});

test("a deprecated match is listed apart and does not raise the best score; a retired match comes after the live ones", async (t) => {
  const search = await searcher(t);
  const found = await search({ dimensions: reports({ selection: "old" }) });
  assert.equal(ids(found).includes("fabric/6"), false);
  assert.deepEqual(idsOf(found.deprecated_matches.operations), ["fabric/6"]);
  assert.deepEqual(ids(found), ["fabric/3", "fabric/7"]);
  assert.match(found.retired["fabric/7"], /^fabric\/7 \(Reports_ListRetired\) was retired by Microsoft on 2026-10-01\. Use fabric\/3 /u);
});

test("offset and limit page the ordered result", async (t) => {
  const search = await searcher(t);
  const dimensions = reports({ resource: "thing" });
  const whole = await search({ dimensions });
  const page = await search({ dimensions, offset: 1, limit: 1 });
  assert.ok(whole.total > 2);
  assert.deepEqual(ids(page), ids(whole).slice(1, 2));
  assert.equal(page.total, whole.total);
  assert.equal(page.next_offset, 2);
  assert.equal(page.limit, 1);
  await assert.rejects(search({ dimensions, offset: -1 }), { code: "api_input_invalid" });
});

test("search reads only index-dimensions.json: raw label files never match, and an operation without an index never matches", async (t) => {
  const search = await searcher(t);
  assert.equal(ids(await search({ dimensions: reports() })).includes("fabric/8"), false);
  assert.equal(ids(await search({ dimensions: reports({ resource: "thing" }) })).includes("fabric/8"), false);
  assert.ok(ids(await search({})).includes("fabric/8"));
  const raw = await search({ dimensions: reports({ resource: "unindexedthing" }) });
  assert.deepEqual(raw.values_in_no_operation, [{ dimension: "resource", value: "unindexedthing" }]);
});
