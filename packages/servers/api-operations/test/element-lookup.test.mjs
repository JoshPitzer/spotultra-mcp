import { copyServiceDiagnostics } from "../../../../test/support/diagnostics-fixture.mjs";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { writeCorpusFile as write, writePermissions } from "./support/synthetic-corpus.mjs";
import { createApiOperationsRuntime } from "../dist/src/runtime.js";
import { operationHandlers } from "../dist/src/server/operations.js";
import { sourcesConfig } from "@spotultra/server-core";
import { candidateRows, runQuestions, settledRun, targetRows } from "./support/runs.mjs";
import { formOf, inputEntries, planOf, stepEntries } from "./support/plan-groups.mjs";
import { refusedAs, refusedRef } from "./support/refusals.mjs";

const shape = sourcesConfig.shape;
const texts = JSON.parse(await readFile(new URL("../config/planning/texts.json", import.meta.url), "utf8"));
const errors = JSON.parse(await readFile(new URL("../config/planning/errors.json", import.meta.url), "utf8"));
const tenant = "11111111-2222-4333-8444-555555555555";
const workspace = "aaaaaaaa-0000-4000-8000-000000000001";
const lake = "aaaaaaaa-0000-4000-8000-000000000002";
const other = "aaaaaaaa-0000-4000-8000-000000000003";
const kelly = "bbbbbbbb-0000-4000-8000-000000000002";
const finance = "cccccccc-0000-4000-8000-000000000004";
const signal = new AbortController().signal;
const lines = ["rule"];
const rules = {
  document: shape.documents.rules, kinds: Object.fromEntries(shape.vocabularies.kind.map((kind) => [kind, "meaning"])), meanings: "meanings", encoded: "encoded", if_omitted: "if_omitted",
  choices: lines, reading_a_list: lines, context: lines, scope: lines, matching: lines, sets: lines, hand_over: lines, same_record: lines, person: lines, content: lines, basis: "basis",
};
const kinds = ["Group", "ServicePrincipal", "User"];
const uuid = (name, extra = {}) => ({ name, type: "string", format: "uuid", ...extra });
const text = (name, extra = {}) => ({ name, type: "string", ...extra });
const returned = (members) => members.map((member) => ({ ...member, always_present: false }));
const listed = (members) => ({ variants: [{ status: 200, lifecycle: { kind: "terminal" }, root: { type: "object" }, members: [{ name: "value", type: "array", always_present: false, items: { type: "object", members: returned(members) } }] }] });
const created = { variants: [{ status: 201, lifecycle: { kind: "terminal" }, root: { type: "object" }, members: returned([uuid("id")]) }] };
const body = (members) => ({ required: true, root: { type: "object" }, additional_properties_allowed: false, members });
const directory = (id, operation, path) => ({
  document: "operation-contract", plane: "Graph", spotultra_id: id, operation, method: "GET", path, host: "graph.microsoft.com", execution_identity: "delegated_only",
  query_parameters: { members: [text("$select", { required: true, fixed_value: "id,displayName" })] }, response: listed([uuid("id"), text("displayName")]),
});
const fabric = (id, operation, method, path, extra) => ({
  document: "operation-contract", plane: "Fabric", spotultra_id: id, operation, method, path, host: "api.fabric.microsoft.com", execution_identity: "delegated_only",
  path_parameters: { members: [...path.matchAll(/\{([^}]+)\}/gu)].map((match) => uuid(match[1], { required: true })) }, ...extra,
});
const items = "/v1/workspaces/{workspaceId}/items";
const tables = `${items}/{itemId}/tables`;
const folders = `${items}/{itemId}/folders`;
const contracts = {
  "microsoft-graph/1": directory("1", "Graph_ListUsers", "/v1.0/users"),
  "microsoft-graph/2": directory("2", "Graph_ListGroups", "/v1.0/groups"),
  "fabric/63": fabric("63", "Items_List", "GET", items, { response: listed([uuid("id"), text("displayName")]) }),
  "fabric/61": fabric("61", "Tables_List", "GET", tables, { response: listed([text("name"), text("location")]) }),
  "fabric/62": fabric("62", "Links_Create", "POST", "/v1/workspaces/{workspaceId}/links", {
    body: body([{ name: "requests", type: "array", required: true, items: { type: "object", members: [uuid("itemId", { required: true }), text("path", { required: true })] } }]), response: created,
  }),
  "fabric/64": fabric("64", "Shares_Create", "POST", `${items}/{itemId}/shares`, { body: body([{ name: "paths", type: "array", required: true, min_items: 1, items: { type: "string" } }]), response: created }),
  "fabric/71": fabric("71", "WorkspaceTables_List", "GET", "/v1/workspaces/{workspaceId}/allTables", { response: listed([text("name"), uuid("item"), text("location")]) }),
  "fabric/72": fabric("72", "Links_CreateAcross", "POST", "/v1/workspaces/{workspaceId}/acrossLinks", {
    body: body([{ name: "requests", type: "array", required: true, items: { type: "object", members: [uuid("itemId", { required: true }), text("path", { required: true })] } }]), response: created,
  }),
  "fabric/73": fabric("73", "Groups_Create", "POST", "/v1/workspaces/{workspaceId}/groups", {
    body: body([{ name: "groups", type: "array", required: true, items: { type: "object", members: [{ name: "requests", type: "array", required: true, items: { type: "object", members: [uuid("itemId", { required: true }), text("path", { required: true })] } }] } }]), response: created,
  }),
  "fabric/74": fabric("74", "Items_Create", "POST", items, { body: body([text("displayName", { required: true })]), response: created }),
  "fabric/75": fabric("75", "Shares_CreateForNew", "POST", `${items}/{itemId}/newShares`, { body: body([{ name: "paths", type: "array", required: true, items: { type: "string" } }]), response: created }),
  "fabric/76": fabric("76", "Shares_CreateAnyForNew", "POST", `${items}/{itemId}/anyShares`, { body: body([{ name: "paths", type: "array", required: true, items: { type: "string" } }]), response: created }),
  "fabric/77": fabric("77", "Folders_List", "GET", folders, { response: listed([text("name"), text("location")]) }),
  "fabric/69": fabric("69", "Links_CreatePaged", "POST", "/v1/workspaces/{workspaceId}/pagedLinks", {
    body: body([{ name: "requests", type: "array", required: true, items: { type: "object", members: [uuid("itemId", { required: true }), text("path", { required: true })] } }]), response: created,
  }),
  "fabric/70": fabric("70", "Tables_ListPage", "GET", `${tables}/page`, {
    response: { variants: [{ status: 200, lifecycle: { kind: "terminal" }, root: { type: "object" }, members: [text("next_page_token", { always_present: false }), { name: "value", type: "array", always_present: false, items: { type: "object", members: returned([text("name"), text("location")]) } }] }] },
  }),
  "fabric/65": fabric("65", "Grants_Create", "POST", "/v1/workspaces/{workspaceId}/grants", {
    body: body([{ name: "principals", type: "array", required: true, items: { type: "object", members: [uuid("id", { required: true }), text("type", { required: true, enum_ref: 264 })] } }]), response: created,
  }),
  "fabric/68": fabric("68", "Rules_Create", "POST", `${items}/{itemId}/rules`, {
    body: body([{ name: "rules", type: "array", required: true, items: { type: "object", members: [text("name", { required: true }), { name: "columns", type: "array", required: true, items: { type: "object", members: [text("tablePath", { required: true })] } }] } }]), response: created,
  }),
};
const member = (name, required, kind, extra = {}) => ({ member: name, required, kind, basis: "rule:test", ...(required || kind === "runtime" ? {} : { if_omitted: { documented: false, basis: "rule:test" } }), ...extra });
const list = (shown) => [{ records: "response:value[]", scope: "caller", paging: { by: "none" }, show: [shown], conditions: [{ member: shown, compare: "value", applied: "after-reading" }] }];
const tableSource = (itemFrom) => ({
  operation: "fabric/61", collection: tables, scope: "caller", records: "response:value[]", identity: "response:value[].name", name: "response:value[].name", match_on: ["response:value[].name"], paging: { by: "none" },
  context: [{ input: "path_parameters:workspaceId", from: "path_parameters:workspaceId" }, { input: "path_parameters:itemId", from: itemFrom }],
  identity_part: { member: "response:value[].location", url_path_from: 2, url_scheme: "https" },
});
const folderSource = { ...tableSource("path_parameters:itemId"), operation: "fabric/77", collection: folders };
const pagedSource = { ...tableSource("body:requests[].itemId"), operation: "fabric/70", collection: `${tables}/page`, paging: { by: "first-page-only", next: "response:next_page_token" } };
const acrossSource = {
  operation: "fabric/71", collection: "/v1/workspaces/{workspaceId}/allTables", scope: "caller", records: "response:value[]", identity: "response:value[].name", name: "response:value[].name", match_on: ["response:value[].name"], paging: { by: "none" },
  context: [{ input: "path_parameters:workspaceId", from: "path_parameters:workspaceId" }], match: [{ record_member: "response:value[].item", equals: "body:requests[].itemId" }],
  identity_part: { member: "response:value[].location", url_path_from: 2, url_scheme: "https" },
};
const itemSource = {
  operation: "fabric/63", collection: items, scope: "caller", records: "response:value[]", identity: "response:value[].id", name: "response:value[].displayName", match_on: ["response:value[].displayName"], paging: { by: "none" },
  context: [{ input: "path_parameters:workspaceId", from: "path_parameters:workspaceId" }],
};
const directorySource = (operation, collection) => ({
  operation, collection, scope: "tenant", records: "response:value[]", identity: "response:value[].id", name: "response:value[].displayName", match_on: ["response:value[].displayName"], paging: { by: "none" },
});
const principals = { User: directorySource("microsoft-graph/1", "/v1.0/users"), Group: directorySource("microsoft-graph/2", "/v1.0/groups") };
const workspaceMember = member("path_parameters:workspaceId", true, "person");
const itemMember = member("path_parameters:itemId", true, "person");
const valueSources = {
  "microsoft-graph/1": { lists: list("response:value[].displayName"), members: [member("query_parameters:$select", true, "fixed_values", { source: { fixed_value: "id,displayName" } })] },
  "microsoft-graph/2": { lists: list("response:value[].displayName"), members: [member("query_parameters:$select", true, "fixed_values", { source: { fixed_value: "id,displayName" } })] },
  "fabric/63": { lists: list("response:value[].displayName"), members: [workspaceMember] },
  "fabric/61": { lists: list("response:value[].name"), members: [workspaceMember, itemMember] },
  "fabric/62": {
    members: [
      workspaceMember,
      member("body:requests[].itemId", true, "identity", { source: itemSource, many: { element: "each requests[] element's itemId", fill: "either" } }),
      member("body:requests[].path", true, "person", { lookup: { source: tableSource("body:requests[].itemId") } }),
    ],
  },
  "fabric/64": { members: [workspaceMember, itemMember, member("body:paths", true, "person", { lookup: { source: tableSource("path_parameters:itemId") } })] },
  "fabric/74": { members: [workspaceMember, member("body:displayName", true, "person")] },
  "fabric/75": {
    members: [
      workspaceMember,
      member("path_parameters:itemId", true, "identity", { source: { ...itemSource, handed_over_by: [{ operation: "fabric/74", returns: "response:id" }] } }),
      member("body:paths", true, "person", { lookup: { source: tableSource("path_parameters:itemId") } }),
    ],
  },
  "fabric/76": {
    members: [
      workspaceMember,
      member("path_parameters:itemId", true, "identity", { source: { ...itemSource, handed_over_by: [{ operation: "fabric/74", returns: "response:id" }] } }),
      member("body:paths", true, "person", { lookup: { any_of: [tableSource("path_parameters:itemId"), folderSource] } }),
    ],
  },
  "fabric/77": { lists: list("response:value[].name"), members: [workspaceMember, itemMember] },
  "fabric/71": { lists: list("response:value[].name"), members: [workspaceMember] },
  "fabric/72": {
    members: [
      workspaceMember,
      member("body:requests[].itemId", true, "identity", { source: itemSource, many: { element: "each requests[] element's itemId", fill: "either" } }),
      member("body:requests[].path", true, "person", { lookup: { source: acrossSource } }),
    ],
  },
  "fabric/73": { members: [workspaceMember, member("body:groups[].requests[].itemId", true, "person"), member("body:groups[].requests[].path", true, "person", { lookup: { source: tableSource("body:groups[].requests[].itemId") } })] },
  "fabric/70": { lists: [{ ...list("response:value[].name")[0], paging: { by: "first-page-only", next: "response:next_page_token" } }], members: [workspaceMember, itemMember] },
  "fabric/69": {
    members: [
      workspaceMember,
      member("body:requests[].itemId", true, "identity", { source: itemSource, many: { element: "each requests[] element's itemId", fill: "either" } }),
      member("body:requests[].path", true, "person", { lookup: { source: pagedSource } }),
    ],
  },
  "fabric/65": {
    members: [
      workspaceMember,
      member("body:principals[].id", true, "gap", { gap: "external:microsoft-entra", lookup: { by: "body:principals[].type", sources: principals } }),
      member("body:principals[].type", true, "fixed_values", { source: { enum_ref: 264 } }),
    ],
  },
  "fabric/68": {
    members: [workspaceMember, itemMember, member("body:rules[].name", true, "person"), member("body:rules[].columns[].tablePath", true, "person", { existing: "onelake-path", lookup: { source: tableSource("path_parameters:itemId") } })],
  },
};
const scopes = { "microsoft-graph/1": ["User.Read.All"], "microsoft-graph/2": ["Group.Read.All"] };
const location = (item, path) => `https://onelake.dfs.fabric.microsoft.com/${workspace}/${item}/${path}`;
const createdItem = "ffffffff-0000-4000-8000-000000000009";
const tablesOf = {
  [createdItem]: [{ name: "orders", location: location(createdItem, "Tables/dbo/orders") }, { name: "orders", location: location(createdItem, "Tables/sales/orders") }],
  [lake]: [{ name: "customer", location: location(lake, "Tables/dbo/customer") }, { name: "orders", location: location(lake, "Tables/dbo/orders") }, { name: "orders", location: location(lake, "Tables/sales/orders") }],
  [other]: [{ name: "customer", location: location(other, "Tables/customer") }],
};
const foldersOf = { [createdItem]: [{ name: "orders", location: location(createdItem, "Files/orders") }] };

async function setup(t, granted = ["User.Read.All", "Group.Read.All"], runs_root) {
  const root = await mkdtemp(join(tmpdir(), "element-lookup-corpus-"));
  const downloads = await mkdtemp(join(tmpdir(), "element-lookup-downloads-"));
  t.after(() => Promise.all([rm(root, { recursive: true, force: true }), rm(downloads, { recursive: true, force: true })]));
  const ids = {};
  for (const [key, document] of Object.entries(contracts)) {
    const [plane, id] = key.split("/");
    (ids[plane] ??= {})[id] = { path: "spec.json", last_updated: "2026-01-01T00:00:00Z" };
    await write(root, `${key}/operation-contract/operation-contract.json`, document);
    await write(root, `${key}/operation-contract/operation-contract-value-source.json`, { document: shape.documents.operation, plane: document.plane, spotultra_id: id, rules: "value-source-rules.json", ...valueSources[key] });
    await write(root, `${key}/operation-contract/operation-contract-value-directory.json`, { document: "operation-contract-value-directory", plane: document.plane, spotultra_id: id, members: [] });
    await write(root, `${key}/what-it-does.md`, `---\ncapability: onelake/elements/${document.operation.toLowerCase()}\npath: ${document.path}\n---\n\n## What it does\n\n${document.operation}.\n`);
    await write(root, `${key}/search-terms.md`, `## Search terms\n\n1. ${document.operation}\n`);
  }
  await writePermissions(root, contracts, scopes);
  await write(root, "index.json", { ids });
  await copyServiceDiagnostics(root);
  await write(root, sourcesConfig.layout.rules_file, rules);
  await write(root, "enum/264/enum.json", { id: 264, type: "string", closed: false, values: kinds });
  const state = { tableReads: [], sent: [] };
  const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
  const runtime = await createApiOperationsRuntime({
    corpus_root: root, downloads_root: downloads, ...(runs_root === undefined ? {} : { runs_root }), invocation: async () => ({ tenant_id: tenant, account_id: "tester" }),
    credentials: { acquire: async () => "test-token", optional: async () => granted },
    fetch: async (address, init) => {
      const path = new URL(String(address)).pathname;
      if (path === "/v1.0/users") return json({ value: [{ id: kelly, displayName: "Kelly Jones" }] });
      if (path === "/v1.0/groups") return json({ value: [{ id: finance, displayName: "Finance" }] });
      if (init.method === "GET" && path.endsWith("/allTables")) return json({ value: [lake, other].flatMap((item) => tablesOf[item].map((entry) => ({ ...entry, item }))) });
      if (init.method === "GET" && path.endsWith("/items")) return json({ value: [{ id: lake, displayName: "lake" }, { id: other, displayName: "other" }] });
      if (init.method === "GET" && path.endsWith("/folders")) return json({ value: foldersOf[path.split("/").at(-2)] ?? [] });
      if (init.method === "GET" && (path.endsWith("/tables") || path.endsWith("/tables/page"))) {
        const item = path.split("/").at(path.endsWith("/page") ? -3 : -2);
        state.tableReads.push(item);
        return json({ value: tablesOf[item] ?? [], ...(path.endsWith("/page") ? { next_page_token: "more" } : {}) });
      }
      state.sent.push(JSON.parse(typeof init.body === "string" ? init.body : Buffer.from(init.body).toString("utf8")));
      return json({ id: "ffffffff-0000-4000-8000-000000000009" }, 201);
    },
  });
  t.after(() => runtime.close());
  const plan = (request) => operationHandlers.operation_plan(runtime, request, signal);
  const internal = (request) => planOf(runtime, request);
  const run = (request) => settledRun(runtime, request, signal);
  const sent = async (request) => {
    const pending = await run(request);
    assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.error ?? pending.questions ?? null));
    await run({ run_id: pending.run_id, confirm: pending.confirmation.digest });
    return state.sent;
  };
  return { state, plan, internal, sent, run, runtime };
}

const named = (name) => ({ match: { displayName: name } });
const table = (name) => ({ match: { name } });
const links = (itemIds, paths) => ({
  goal: { operations: ["fabric/62"] },
  answers: { "g1/path_parameters:workspaceId": { value: workspace }, "g1/body:requests[].itemId": { each: itemIds }, ...(paths === undefined ? {} : { "g1/body:requests[].path": paths }) },
});
const shares = (paths) => ({ goal: { operations: ["fabric/64"] }, answers: { "g1/path_parameters:workspaceId": { value: workspace }, "g1/path_parameters:itemId": { value: lake }, "g1/body:paths": paths } });
const grants = (types, ids) => ({ goal: { operations: ["fabric/65"] }, answers: { "g1/path_parameters:workspaceId": { value: workspace }, "g1/body:principals[].type": { value: types }, "g1/body:principals[].id": ids } });
const rulesOf = (elements) => ({ goal: { operations: ["fabric/68"] }, answers: { "g1/path_parameters:workspaceId": { value: workspace }, "g1/path_parameters:itemId": { value: lake }, "g1/body:rules": { each: elements } } });
const input = (made, ref) => inputEntries(made).find((entry) => entry.ref === ref);
const refusal = async (promise) => { try { await promise; return undefined; } catch (error) { return error; } };

test("an element member with a lookup is asked for each element as a stated value or a record named with match", async (t) => {
  const { plan, internal } = await setup(t);
  const asked = formOf(await plan(links([named("lake")])), "g1/body:requests[].path");
  assert.deepEqual([asked.value, asked.match, asked.each], [true, ["name"], true]);
  const question = (await internal(links([named("lake")]))).questions.find((entry) => entry.ref === "g1/body:requests[].path");
  assert.ok(question.ask.endsWith(texts.elements_lookup_says));
});

test("a matched element gets its own lookup step and a stated element is sent as given", async (t) => {
  const { internal, sent, state } = await setup(t);
  const request = links([named("lake"), named("other")], { each: [table("customer"), { value: "Files/raw" }] });
  const made = await internal(request);
  assert.equal(made.runnable, true);
  const lookups = stepEntries(made).filter((step) => step.operation === "fabric/61");
  assert.deepEqual(lookups.map((step) => [step.step, step.role]), [["g1/body:requests[].path/each:0", "lookup"]]);
  const binding = input(made, "g1/body:requests[].path").binding;
  assert.equal(binding.kind, "elements");
  assert.deepEqual(binding.value, [null, "Files/raw"]);
  assert.deepEqual(binding.lookups.map(({ at, match }) => ({ at, match })), [{ at: [0], match: { "response:value[].name": "customer" } }]);
  assert.deepEqual(await sent(request), [{ requests: [{ itemId: lake, path: "Tables/dbo/customer" }, { itemId: other, path: "Files/raw" }] }]);
  assert.deepEqual(state.tableReads, [lake]);
});

test("each matched element is looked up with its own element's context", async (t) => {
  const { internal, sent, state } = await setup(t);
  const request = links([named("lake"), named("other")], { each: [table("customer"), table("customer")] });
  const made = await internal(request);
  assert.equal(made.runnable, true);
  assert.deepEqual(stepEntries(made).filter((step) => step.operation === "fabric/61").map((step) => step.step), ["g1/body:requests[].path/each:0", "g1/body:requests[].path/each:1"]);
  assert.deepEqual(await sent(request), [{ requests: [{ itemId: lake, path: "Tables/dbo/customer" }, { itemId: other, path: "Tables/customer" }] }]);
  assert.deepEqual([...state.tableReads].sort(), [lake, other].sort());
});

test("elements with the same context share one read", async (t) => {
  const { sent, state } = await setup(t);
  assert.deepEqual(await sent(links([named("lake"), named("lake")], { each: [table("customer"), table("customer")] })), [{ requests: [{ itemId: lake, path: "Tables/dbo/customer" }, { itemId: lake, path: "Tables/dbo/customer" }] }]);
  assert.deepEqual(state.tableReads, [lake]);
});

test("a keyed lookup reads each element's list by that element's kind", async (t) => {
  const { internal, sent } = await setup(t);
  const request = grants(["User", "Group"], { each: [named("Kelly Jones"), named("Finance")] });
  const made = await internal(request);
  assert.equal(made.runnable, true);
  assert.deepEqual(stepEntries(made).filter((step) => step.role === "lookup").map((step) => [step.step, step.operation]), [["g1/body:principals[].id/each:0", "microsoft-graph/1"], ["g1/body:principals[].id/each:1", "microsoft-graph/2"]]);
  assert.deepEqual(await sent(request), [{ principals: [{ id: kelly, type: "User" }, { id: finance, type: "Group" }] }]);
});

test("elements that are all stated are sent as given, with no lookup", async (t) => {
  const { internal, sent, state } = await setup(t);
  const request = links([named("lake"), named("other")], { each: [{ value: "Files/a" }, { value: "Files/b" }] });
  const made = await internal(request);
  assert.deepEqual(input(made, "g1/body:requests[].path").binding, { kind: "value", value: ["Files/a", "Files/b"] });
  assert.deepEqual(stepEntries(made).filter((step) => step.operation === "fabric/61"), []);
  assert.deepEqual(await sent(request), [{ requests: [{ itemId: lake, path: "Files/a" }, { itemId: other, path: "Files/b" }] }]);
  assert.deepEqual(state.tableReads, []);
});

test("a member that takes a list resolves each of its entries", async (t) => {
  const { internal, sent } = await setup(t);
  const request = shares({ each: [table("customer"), { value: "Files/raw" }] });
  const made = await internal(request);
  assert.equal(made.runnable, true);
  assert.deepEqual(stepEntries(made).filter((step) => step.role === "lookup").map((step) => step.step), ["g1/body:paths/each:0"]);
  assert.deepEqual(await sent(request), [{ paths: ["Tables/dbo/customer", "Files/raw"] }]);
});

test("a leaf of a written list may name its record with match", async (t) => {
  const { internal, sent } = await setup(t);
  const request = rulesOf([{ name: "first", columns: [{ tablePath: table("customer") }, { tablePath: "Files/x" }] }]);
  const made = await internal(request);
  assert.equal(made.runnable, true);
  assert.deepEqual(stepEntries(made).filter((step) => step.role === "lookup").map((step) => step.step), ["g1/body:rules[].columns[].tablePath/each:0.0"]);
  assert.deepEqual(input(made, "g1/body:rules[].columns[].tablePath").binding.value, [[null, "Files/x"]]);
  assert.deepEqual(await sent(request), [{ rules: [{ name: "first", columns: [{ tablePath: "Tables/dbo/customer" }, { tablePath: "Files/x" }] }] }]);
});

test("an element answered in neither form, a match on a member without a lookup, and a match with the lookup off are refused", async (t) => {
  const { plan } = await setup(t);
  for (const entry of [{ id: "customer" }, { match: { name: "customer" }, value: "Files/raw" }, { match: {} }]) {
    const refused = await refusal(plan(links([named("lake")], { each: [entry] })));
    assert.equal(refused?.code, errors.answers_refused.code, JSON.stringify(entry));
    assert.match(refused.message, new RegExp(errors.reasons.element_forms.slice(0, 40).replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"), "u"));
  }
  const unlooked = await refusal(plan(rulesOf([{ name: { match: { name: "x" } }, columns: [{ tablePath: "Files/x" }] }])));
  assert.equal(unlooked?.code, errors.answers_refused.code);
  assert.ok(unlooked.message.includes(errors.reasons.match_no_lookup));
  const { plan: offPlan } = await setup(t, []);
  const off = await refusal(offPlan(grants(["User", "Group"], { each: [named("Kelly Jones"), { value: finance }] })));
  assert.equal(off?.code, errors.answers_refused.code);
  assert.ok(off.message.includes(texts.gap_lookup_off[2].slice(0, 40)));
});

test("with the lookup off, elements stated as values still plan", async (t) => {
  const { internal } = await setup(t, []);
  const made = await internal(grants(["User", "Group"], { each: [{ value: kelly }, { value: finance }] }));
  assert.equal(made.runnable, true);
  assert.deepEqual(input(made, "g1/body:principals[].id").binding, { kind: "value", value: [kelly, finance] });
});

test("an answer at a matched element's own step ref replaces that element's match, as a run's question for it asks", async (t) => {
  const { plan, internal, sent } = await setup(t);
  const request = links([named("lake"), named("other")], { each: [table("missing"), { value: "Files/raw" }] });
  request.answers["g1/body:requests[].path/each:0"] = table("customer");
  const made = await internal(request);
  assert.equal(made.runnable, true);
  assert.deepEqual(input(made, "g1/body:requests[].path").binding.lookups.map(({ match }) => match), [{ "response:value[].name": "customer" }]);
  assert.deepEqual(await sent(request), [{ requests: [{ itemId: lake, path: "Tables/dbo/customer" }, { itemId: other, path: "Files/raw" }] }]);
  const stated = await internal({ ...request, answers: { ...request.answers, "g1/body:requests[].path/each:0": { value: "Files/x" } } });
  assert.deepEqual(input(stated, "g1/body:requests[].path").binding, { kind: "value", value: ["Files/x", "Files/raw"] });
  const stray = await refusal(plan({ ...request, answers: { ...request.answers, "g1/body:requests[].path/each:0": { set: "all" } } }));
  assert.ok(refusedAs("g1/body:requests[].path/each:0", "each element of this input is answered with value")(stray));
});

const paged = (itemIds, paths) => ({ ...links(itemIds, paths), goal: { operations: ["fabric/69"] } });

test("a matched element that needs a pick at run time is asked at its own step ref and takes the token there", async (t) => {
  const { run, state } = await setup(t);
  const request = paged([named("lake"), named("other")], { each: [table("customer"), { value: "Files/raw" }] });
  const pending = await run(request);
  assert.equal(pending.status, "needs_answer", JSON.stringify(pending.error ?? null));
  const [question] = runQuestions(pending);
  assert.equal(question.ref, "g1/body:requests[].path/each:0");
  const candidate = candidateRows(pending, question.ref).find((entry) => entry.name === "customer");
  assert.equal(candidate.id, "Tables/dbo/customer");
  const confirming = await run({ run_id: pending.run_id, answers: { [question.ref]: { token: candidate.token } } });
  assert.equal(confirming.status, "needs_confirmation", JSON.stringify(confirming.error ?? confirming.questions ?? null));
  await run({ run_id: pending.run_id, confirm: confirming.confirmation.digest });
  assert.deepEqual(state.sent, [{ requests: [{ itemId: lake, path: "Tables/dbo/customer" }, { itemId: other, path: "Files/raw" }] }]);
});

test("an element question survives a restart and is still answered at its step ref", async (t) => {
  const runs_root = await mkdtemp(join(tmpdir(), "element-lookup-runs-"));
  let second;
  t.after(async () => { await second?.runtime.close(); await rm(runs_root, { recursive: true, force: true }); });
  const request = paged([named("lake"), named("other")], { each: [table("customer"), { value: "Files/raw" }] });
  const first = await setup(t, undefined, runs_root);
  const pending = await first.run(request);
  assert.equal(pending.status, "needs_answer");
  await first.runtime.close();
  second = await setup(t, undefined, runs_root);
  const restored = await second.run({ run_id: pending.run_id, status: true });
  assert.equal(runQuestions(restored)[0]?.ref, "g1/body:requests[].path/each:0", JSON.stringify(restored.error ?? restored.questions ?? null));
  const token = candidateRows(restored, "g1/body:requests[].path/each:0").find((entry) => entry.name === "customer").token;
  const confirming = await second.run({ run_id: pending.run_id, answers: { "g1/body:requests[].path/each:0": { token } } });
  assert.equal(confirming.status, "needs_confirmation", JSON.stringify(confirming.error ?? confirming.questions ?? null));
});

test("after a write, a record picked from the second of two lists for one element keeps its list when the run is restored, and the next element is still asked", async (t) => {
  const runs_root = await mkdtemp(join(tmpdir(), "element-lookup-pooled-"));
  let second;
  t.after(async () => { await second?.runtime.close(); await rm(runs_root, { recursive: true, force: true }); });
  const request = {
    goal: { operations: ["fabric/74", "fabric/76"] },
    answers: { "g1/path_parameters:workspaceId": { value: workspace }, "g1/body:displayName": { value: "fresh" }, "g2/path_parameters:workspaceId": { value: workspace }, "g2/body:paths": { each: [table("orders"), table("orders")] } },
  };
  const first = await setup(t, undefined, runs_root);
  let view = await first.run(request);
  for (let round = 0; view.status === "needs_confirmation" && round < 3; round += 1) view = await first.run({ run_id: view.run_id, confirm: view.confirmation.digest });
  assert.equal(runQuestions(view)[0]?.ref, "g2/body:paths/each:0", JSON.stringify(view.error ?? null));
  const folder = candidateRows(view, "g2/body:paths/each:0").find((entry) => entry.id === "Files/orders");
  const next = await first.run({ run_id: view.run_id, answers: { "g2/body:paths/each:0": { token: folder.token } } });
  assert.equal(runQuestions(next)[0]?.ref, "g2/body:paths/each:1", JSON.stringify(next.error ?? null));
  await first.runtime.close();
  second = await setup(t, undefined, runs_root);
  const restored = await second.run({ run_id: view.run_id, status: true });
  const question = runQuestions(restored)[0];
  assert.equal(question?.ref, "g2/body:paths/each:1", JSON.stringify(restored.error ?? restored.questions ?? null));
  const sales = candidateRows(restored, question.ref).find((entry) => entry.id === "Tables/sales/orders");
  const confirming = await second.run({ run_id: view.run_id, answers: { "g2/body:paths/each:1": { token: sales.token } } });
  assert.equal(confirming.status, "needs_confirmation", JSON.stringify(confirming.error ?? confirming.questions ?? null));
  assert.deepEqual(targetRows(confirming).filter((entry) => entry.ref === "g2/body:paths").map((entry) => [entry.element, entry.id]), [[[0], "Files/orders"], [[1], "Tables/sales/orders"]]);
  await second.run({ run_id: view.run_id, confirm: confirming.confirmation.digest });
  assert.deepEqual(second.state.sent, [{ paths: ["Files/orders", "Tables/sales/orders"] }]);
});

test("a list-valued member is checked at its full length, so one matched entry meets its minimum", async (t) => {
  const { plan, sent } = await setup(t);
  const request = shares({ each: [table("customer")] });
  assert.equal((await plan(request)).runnable, true);
  assert.deepEqual(await sent(request), [{ paths: ["Tables/dbo/customer"] }]);
});

test("a written-list element that leaves out a looked-up leaf is not taken for a blank value", async (t) => {
  const { internal } = await setup(t);
  const made = await internal(rulesOf([{ name: "first", columns: [{ tablePath: table("customer") }] }, { name: "second" }]));
  assert.deepEqual(input(made, "g1/body:rules[].columns[].tablePath").binding.value, [[null], null]);
  assert.deepEqual(input(made, "g1/body:rules[].columns[].tablePath").binding.lookups.map(({ at }) => at), [[0, 0]]);
});

test("a later element whose kind is not stated, or has no list, is refused", async (t) => {
  const { plan } = await setup(t);
  const unknown = await refusal(plan(grants(["User"], { each: [named("Kelly Jones"), named("Finance")] })));
  assert.equal(unknown?.code, errors.answers_refused.code);
  assert.ok(unknown.message.includes(errors.reasons.lookup_kind_first));
  assert.equal(refusedRef(unknown), "g1/body:principals[].id/each:1");
  const unlisted = await refusal(plan(grants(["User", "ServicePrincipal"], { each: [named("Kelly Jones"), named("Finance")] })));
  assert.equal(unlisted?.code, errors.answers_refused.code);
  assert.ok(unlisted.message.includes(errors.reasons.lookup_no_list[0] + "ServicePrincipal"));
});

test("a source's record match reads each element's own value of the member it equals", async (t) => {
  const { sent } = await setup(t);
  const request = { ...links([named("lake"), named("other")], { each: [table("customer"), table("customer")] }), goal: { operations: ["fabric/72"] } };
  assert.deepEqual(await sent(request), [{ requests: [{ itemId: lake, path: "Tables/dbo/customer" }, { itemId: other, path: "Tables/customer" }] }]);
});

test("a context from a member two lists deep takes that element's own value", async (t) => {
  const { internal, sent, state } = await setup(t);
  const request = { goal: { operations: ["fabric/73"] }, answers: { "g1/path_parameters:workspaceId": { value: workspace }, "g1/body:groups": { each: [{ requests: [{ itemId: lake, path: table("customer") }, { itemId: other, path: table("customer") }] }] } } };
  const made = await internal(request);
  assert.deepEqual(stepEntries(made).filter((step) => step.role === "lookup").map((step) => step.step), ["g1/body:groups[].requests[].path/each:0.0", "g1/body:groups[].requests[].path/each:0.1"]);
  assert.deepEqual(await sent(request), [{ groups: [{ requests: [{ itemId: lake, path: "Tables/dbo/customer" }, { itemId: other, path: "Tables/customer" }] }] }]);
  assert.deepEqual([...state.tableReads].sort(), [lake, other].sort());
});

test("keyed elements may mix a stated ID with a looked-up one", async (t) => {
  const { plan, internal, sent } = await setup(t);
  const asked = formOf(await plan({ goal: { operations: ["fabric/65"] }, answers: { "g1/path_parameters:workspaceId": { value: workspace } } }), "g1/body:principals[].type");
  assert.equal(asked.each_element, true);
  const request = grants(["User", "Group"], { each: [{ value: kelly }, named("Finance")] });
  const made = await internal(request);
  assert.deepEqual(stepEntries(made).filter((step) => step.role === "lookup").map((step) => [step.step, step.operation]), [["g1/body:principals[].id/each:1", "microsoft-graph/2"]]);
  assert.deepEqual(await sent(request), [{ principals: [{ id: kelly, type: "User" }, { id: finance, type: "Group" }] }]);
});

test("after a write, an element question restored from disk still offers its records and takes a pick", async (t) => {
  const runs_root = await mkdtemp(join(tmpdir(), "element-lookup-sent-"));
  let second;
  t.after(async () => { await second?.runtime.close(); await rm(runs_root, { recursive: true, force: true }); });
  const request = {
    goal: { operations: ["fabric/74", "fabric/75"] },
    answers: { "g1/path_parameters:workspaceId": { value: workspace }, "g1/body:displayName": { value: "fresh" }, "g2/path_parameters:workspaceId": { value: workspace }, "g2/body:paths": { each: [table("orders"), { value: "Files/raw" }] } },
  };
  const first = await setup(t, undefined, runs_root);
  let view = await first.run(request);
  for (let round = 0; view.status === "needs_confirmation" && round < 3; round += 1) view = await first.run({ run_id: view.run_id, confirm: view.confirmation.digest });
  assert.equal(view.status, "needs_answer", JSON.stringify(view.error ?? null));
  assert.deepEqual(first.state.sent, [{ displayName: "fresh" }]);
  assert.equal(runQuestions(view)[0].ref, "g2/body:paths/each:0");
  await first.runtime.close();
  second = await setup(t, undefined, runs_root);
  const restored = await second.run({ run_id: view.run_id, status: true });
  const question = runQuestions(restored)[0];
  assert.equal(question?.ref, "g2/body:paths/each:0", JSON.stringify(restored.error ?? restored.questions ?? null));
  assert.deepEqual([question.form.value, question.form.with], [undefined, undefined]);
  assert.deepEqual(candidateRows(restored, question.ref).map((entry) => entry.id).sort(), ["Tables/dbo/orders", "Tables/sales/orders"]);
  const picked = candidateRows(restored, question.ref).find((entry) => entry.id === "Tables/sales/orders");
  let after = await second.run({ run_id: view.run_id, answers: { [question.ref]: { token: picked.token } } });
  for (let round = 0; after.status === "needs_confirmation" && round < 3; round += 1) after = await second.run({ run_id: view.run_id, confirm: after.confirmation.digest });
  assert.equal(after.status, "completed", JSON.stringify(after.error ?? after.questions ?? null));
  assert.deepEqual(second.state.sent, [{ paths: ["Tables/sales/orders", "Files/raw"] }]);
});
