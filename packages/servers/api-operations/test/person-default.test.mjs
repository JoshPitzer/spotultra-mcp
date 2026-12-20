import { copyServiceDiagnostics } from "../../../../test/support/diagnostics-fixture.mjs";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { writeCorpusFile as write, writePermissions } from "./support/synthetic-corpus.mjs";
import { createApiOperationsRuntime } from "../dist/src/runtime.js";
import { operationHandlers } from "../dist/src/server/operations.js";
import { interleave, sourcesConfig } from "@spotultra/server-core";
import { defaultedRows, runQuestions, settledRun } from "./support/runs.mjs";
import { formOf, planOf, rowsOf, stepEntries } from "./support/plan-groups.mjs";

const shape = sourcesConfig.shape;
const runsTexts = JSON.parse(await readFile(new URL("../config/runs/texts.json", import.meta.url), "utf8"));
const planningErrors = JSON.parse(await readFile(new URL("../config/planning/errors.json", import.meta.url), "utf8"));
const tenant = "11111111-2222-4333-8444-555555555555";
const workspace = "aaaaaaaa-0000-4000-8000-000000000001";
const signal = new AbortController().signal;
const lines = ["rule"];
const rules = {
  document: shape.documents.rules, kinds: Object.fromEntries(shape.vocabularies.kind.map((kind) => [kind, "meaning"])), meanings: "meanings", encoded: "encoded", if_omitted: "if_omitted",
  choices: lines, reading_a_list: lines, context: lines, scope: lines, matching: lines, sets: lines, hand_over: lines, same_record: lines, person: lines, content: lines, basis: "basis",
};
const text = (name, extra = {}) => ({ name, type: "string", ...extra });
const returned = (members) => members.map((member) => ({ ...member, always_present: false }));
const listed = (members) => ({ variants: [{ status: 200, lifecycle: { kind: "terminal" }, root: { type: "object" }, members: [{ name: "value", type: "array", always_present: false, items: { type: "object", members: returned(members) } }] }] });
const created = { variants: [{ status: 201, lifecycle: { kind: "terminal" }, root: { type: "object" }, members: returned([text("id")]) }] };
const body = (members) => ({ required: true, root: { type: "object" }, additional_properties_allowed: false, members });
const requests = (members) => ({ name: "requests", type: "array", required: true, items: { type: "object", members } });
const fabric = (id, operation, method, path, extra) => ({
  document: "operation-contract", plane: "Fabric", spotultra_id: id, operation, method, path, host: "api.fabric.microsoft.com", execution_identity: "delegated_only",
  path_parameters: { members: [text("workspaceId", { required: true, format: "uuid" })] }, ...extra,
});
const tablesPath = "/v1/workspaces/{workspaceId}/tables";
const foldersPath = "/v1/workspaces/{workspaceId}/folders";
const contracts = {
  "fabric/61": fabric("61", "Tables_List", "GET", tablesPath, { response: listed([text("name")]) }),
  "fabric/63": fabric("63", "Folders_List", "GET", foldersPath, { response: listed([text("id"), text("displayName"), text("region"), text("schema"), text("label")]) }),
  "fabric/71": fabric("71", "Links_CreateEach", "POST", "/v1/workspaces/{workspaceId}/each", { body: body([requests([text("name", { required: true }), text("target", { required: true }), text("holder", { required: true }), text("folder", { required: true })])]), response: created }),
  "fabric/72": fabric("72", "Links_CreateFixed", "POST", "/v1/workspaces/{workspaceId}/fixed", { body: body([text("holder", { required: true }), text("tag", { required: true }), requests([text("name", { required: true }), text("folder", { required: true })])]), response: created }),
  "fabric/73": fabric("73", "Links_CreateTargeted", "POST", "/v1/workspaces/{workspaceId}/targeted", { body: body([text("target", { required: true }), text("holder", { required: true }), requests([text("name", { required: true }), text("folder", { required: true })])]), response: created }),
  "fabric/74": fabric("74", "Links_CreateSingle", "POST", "/v1/workspaces/{workspaceId}/single", { body: body([text("holder", { required: true }), text("folder", { required: true })]), response: created }),
  "fabric/75": fabric("75", "Links_CreateOwned", "POST", "/v1/workspaces/{workspaceId}/owned", { body: body([text("target", { required: true }), text("holder", { required: true }), text("folder", { required: true })]), response: created }),
  "fabric/76": fabric("76", "Folders_ListPage", "GET", `${foldersPath}/page`, { response: { variants: [{ status: 200, lifecycle: { kind: "terminal" }, root: { type: "object" }, members: [text("next_page_token", { always_present: false }), { name: "value", type: "array", always_present: false, items: { type: "object", members: returned([text("id"), text("displayName"), text("region"), text("schema"), text("label")]) } }] }] } }),
  "fabric/77": fabric("77", "Links_CreatePaged", "POST", "/v1/workspaces/{workspaceId}/paged", { body: body([text("holder", { required: true }), text("folder", { required: true })]), response: created }),
  "fabric/78": fabric("78", "Links_CreateNamed", "POST", "/v1/workspaces/{workspaceId}/named", { body: body([text("holder", { required: true }), requests([text("name", { required: true }), text("folder", { required: true })])]), response: created }),
  "microsoft-graph/1": {
    document: "operation-contract", plane: "Graph", spotultra_id: "1", operation: "Graph_ListUsers", method: "GET", path: "/v1.0/users", host: "graph.microsoft.com", execution_identity: "delegated_only",
    query_parameters: { members: [text("$select", { required: true, fixed_value: "id,displayName" })] }, response: listed([text("id"), text("displayName")]),
  },
};
const member = (name, required, kind, extra = {}) => ({ member: name, required, kind, basis: "rule:test", ...(required || kind === "runtime" ? {} : { if_omitted: { documented: false, basis: "rule:test" } }), ...extra });
const workspaceMember = member("path_parameters:workspaceId", true, "person");
const tables = {
  operation: "fabric/61", collection: tablesPath, scope: "caller", records: "response:value[]", identity: "response:value[].name", name: "response:value[].name",
  match_on: ["response:value[].name"], paging: { by: "none" }, context: [{ input: "path_parameters:workspaceId", from: "path_parameters:workspaceId" }],
};
const folders = {
  operation: "fabric/63", collection: foldersPath, scope: "caller", records: "response:value[]", identity: "response:value[].id", name: "response:value[].displayName",
  match_on: ["response:value[].displayName"], paging: { by: "none" }, context: [{ input: "path_parameters:workspaceId", from: "path_parameters:workspaceId" }],
};
const pagedFolders = { ...folders, operation: "fabric/76", collection: `${foldersPath}/page`, paging: { by: "first-page-only", next: "response:next_page_token" } };
const users = { operation: "microsoft-graph/1", collection: "/v1.0/users", scope: "tenant", records: "response:value[]", identity: "response:value[].id", name: "response:value[].displayName", match_on: ["response:value[].displayName"], paging: { by: "none" } };
const schemaParts = [{ literal: "Tables" }, { field: "response:value[].schema", optional: true }];
const list = (shown, extra = {}) => [{ records: "response:value[]", scope: "caller", paging: { by: "none" }, show: [shown], conditions: [{ member: shown, compare: "value", applied: "after-reading" }], ...extra }];
const valueSources = {
  "fabric/61": { lists: list("response:value[].name"), members: [workspaceMember] },
  "fabric/63": { lists: list("response:value[].displayName", { key: ["response:value[].id", "response:value[].region"] }), members: [workspaceMember] },
  "fabric/71": {
    members: [
      workspaceMember, member("body:requests[].name", true, "person"), member("body:requests[].target", true, "person", { lookup: { source: tables } }), member("body:requests[].holder", true, "person"),
      member("body:requests[].folder", true, "person", { default: { when: { member: "body:requests[].target", resolved_by: "fabric/61" }, record: { source: folders, identity_from: "body:requests[].holder" }, parts: schemaParts, separator: "/" } }),
    ],
  },
  "fabric/72": {
    members: [
      workspaceMember, member("body:holder", true, "person"), member("body:tag", true, "person"), member("body:requests[].name", true, "person"),
      member("body:requests[].folder", true, "person", { default: { record: { source: folders, identity_from: "body:holder" }, parts: [{ field: "response:value[].label" }, "body:tag"], separator: "-" } }),
    ],
  },
  "fabric/73": {
    members: [
      workspaceMember, member("body:target", true, "person", { lookup: { source: tables } }), member("body:holder", true, "person"), member("body:requests[].name", true, "person"),
      member("body:requests[].folder", true, "person", { default: { when: { member: "body:target", resolved_by: "fabric/61" }, record: { source: folders, identity_from: "body:holder" }, parts: schemaParts, separator: "/" } }),
    ],
  },
  "fabric/74": {
    members: [
      workspaceMember, member("body:holder", true, "person"),
      member("body:folder", true, "person", { default: { record: { source: folders, identity_from: "body:holder" }, parts: [{ field: "response:value[].schema", optional: true }, { field: "response:value[].label", optional: true }], separator: "/" } }),
    ],
  },
  "fabric/75": {
    members: [
      workspaceMember, member("body:target", true, "person", { lookup: { source: tables } }), member("body:holder", true, "person"),
      member("body:folder", true, "person", { default: { when: { member: "body:target", resolved_by: "fabric/61" }, record: { source: users, identity_from: "body:holder" }, parts: [{ literal: "Users" }, { field: "response:value[].displayName" }], separator: "/" } }),
    ],
  },
  "fabric/76": { lists: [{ ...list("response:value[].displayName")[0], paging: { by: "first-page-only", next: "response:next_page_token" } }], members: [workspaceMember] },
  "fabric/77": { members: [workspaceMember, member("body:holder", true, "person"), member("body:folder", true, "person", { default: { record: { source: pagedFolders, identity_from: "body:holder" }, parts: schemaParts, separator: "/" } })] },
  "fabric/78": {
    members: [
      workspaceMember, member("body:holder", true, "person"), member("body:requests[].name", true, "person"),
      member("body:requests[].folder", true, "person", { lookup: { source: folders }, default: { record: { source: users, identity_from: "body:holder" }, parts: [{ literal: "Users" }, { field: "response:value[].displayName" }], separator: "/" } }),
    ],
  },
  "microsoft-graph/1": {
    lists: [{ records: "response:value[]", scope: "tenant", paging: { by: "none" }, show: ["response:value[].displayName"], conditions: [{ member: "response:value[].displayName", compare: "value", applied: "after-reading" }] }],
    members: [member("query_parameters:$select", true, "fixed_values", { source: { fixed_value: "id,displayName" } })],
  },
};
const held = [
  { id: "h1", displayName: "One", region: "eu", schema: "dbo", label: "one" },
  { id: "h2", displayName: "Two", region: "eu", label: "two" },
  { id: "h3", displayName: "Three", region: "eu", schema: "s3" },
  { id: "h4", displayName: "Four", region: "eu" },
  { id: "dup", displayName: "Dup A", region: "eu", schema: "a" },
  { id: "dup", displayName: "Dup B", region: "us", schema: "b" },
];

async function setup(t, granted = ["User.Read.All"]) {
  const root = await mkdtemp(join(tmpdir(), "person-default-corpus-"));
  const downloads = await mkdtemp(join(tmpdir(), "person-default-downloads-"));
  t.after(() => Promise.all([rm(root, { recursive: true, force: true }), rm(downloads, { recursive: true, force: true })]));
  const ids = {};
  for (const [key, document] of Object.entries(contracts)) {
    const [plane, id] = key.split("/");
    (ids[plane] ??= {})[id] = { path: "spec.json", last_updated: "2026-01-01T00:00:00Z" };
    await write(root, `${key}/operation-contract/operation-contract.json`, document);
    await write(root, `${key}/operation-contract/operation-contract-value-source.json`, { document: shape.documents.operation, plane: document.plane, spotultra_id: id, rules: "value-source-rules.json", ...valueSources[key] });
    await write(root, `${key}/operation-contract/operation-contract-value-directory.json`, { document: "operation-contract-value-directory", plane: document.plane, spotultra_id: id, members: [] });
    await write(root, `${key}/what-it-does.md`, `---\ncapability: links/defaults/${document.operation.toLowerCase()}\npath: ${document.path}\n---\n\n## What it does\n\n${document.operation}.\n`);
    await write(root, `${key}/search-terms.md`, `## Search terms\n\n1. ${document.operation}\n`);
  }
  await writePermissions(root, contracts, { "microsoft-graph/1": ["User.Read.All"] });
  await write(root, "index.json", { ids });
  await copyServiceDiagnostics(root);
  await write(root, sourcesConfig.layout.rules_file, rules);
  const state = { reads: [], sent: [] };
  const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
  const runtime = await createApiOperationsRuntime({
    corpus_root: root, downloads_root: downloads, invocation: async () => ({ tenant_id: tenant, account_id: "tester" }),
    credentials: { acquire: async () => "test-token", optional: async () => granted },
    fetch: async (address, init) => {
      const path = new URL(String(address)).pathname;
      if (init.method === "GET") state.reads.push(path);
      if (path === "/v1.0/users") return json({ value: [{ id: "u1", displayName: "Kelly" }] });
      if (path.endsWith("/tables")) return json({ value: [{ name: "customer" }, { name: "orders" }] });
      if (path.endsWith("/folders")) return json({ value: held });
      if (path.endsWith("/folders/page")) return json({ value: held, next_page_token: "more" });
      state.sent.push(JSON.parse(typeof init.body === "string" ? init.body : Buffer.from(init.body).toString("utf8")));
      return json({ id: "ffffffff-0000-4000-8000-000000000009" }, 201);
    },
  });
  t.after(() => runtime.close());
  const plan = (goal, answers) => operationHandlers.operation_plan(runtime, { goal: { operations: [goal] }, answers: { "g1/path_parameters:workspaceId": { value: workspace }, ...answers } }, signal);
  const internal = (goal, answers) => planOf(runtime, { goal: { operations: [goal] }, answers: { "g1/path_parameters:workspaceId": { value: workspace }, ...answers } });
  const run = (request) => settledRun(runtime, request, signal);
  const start = (goal, answers) => run({ goal: { operations: [goal] }, answers: { "g1/path_parameters:workspaceId": { value: workspace }, ...answers } });
  const confirmed = async (pending) => {
    assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.error ?? pending.questions ?? null));
    await run({ run_id: pending.run_id, confirm: pending.confirmation.digest });
    return state.sent.at(-1);
  };
  return { state, plan, internal, run, start, confirmed };
}

const row = (made, name) => made.inputs.find((entry) => entry.member === name);
const asked = (view, ref) => {
  assert.equal(view.status, "needs_answer", JSON.stringify(view));
  assert.equal(view.error.message, undefined);
  return runQuestions(view).find((question) => question.ref === ref).ask;
};
const each = (holders) => ({
  "g1/body:requests[].name": { value: holders.map((_, index) => `link${index}`) },
  "g1/body:requests[].target": { each: holders.map(() => ({ match: { name: "customer" } })) },
  "g1/body:requests[].holder": { value: holders },
});

test("a default read from each element's own record looks each element up, and fills every element", async (t) => {
  const { plan, internal, start, confirmed } = await setup(t);
  const made = await plan("fabric/71", each(["h1", "h2"]));
  assert.equal(made.runnable, true, JSON.stringify([made.questions, made.blocked]));
  const inner = await internal("fabric/71", each(["h1", "h2"]));
  assert.deepEqual(row(inner, "body:requests[].folder").binding.lookups.map((lookup) => lookup.at), [[0], [1]]);
  assert.equal(stepEntries(inner).filter((step) => step.operation === "fabric/63").length, 2);
  const pending = await start("fabric/71", each(["h1", "h2"]));
  assert.deepEqual(defaultedRows(pending).map((entry) => [entry.elements, entry.value, entry.from]), [[[[0]], "Tables/dbo", "One"], [[[1]], "Tables", "Two"]]);
  assert.deepEqual((await confirmed(pending)).requests.map((entry) => entry.folder), ["Tables/dbo", "Tables"]);
});

test("an element whose record is missing at run time is asked alone, and the other element keeps its default", async (t) => {
  const { start, run, confirmed } = await setup(t);
  const stopped = await start("fabric/71", each(["h1", "gone"]));
  assert.equal(stopped.status, "needs_answer", JSON.stringify(stopped));
  assert.equal(stopped.error.code, "default_unavailable");
  const label = "g1/body:requests[].folder" + interleave(runsTexts.default_elements, [JSON.stringify([[1]])]);
  assert.equal(asked(stopped, "g1/body:requests[].folder"), interleave(runsTexts.default_records, [label, "/v1/workspaces/{workspaceId}/folders (fabric/63)", JSON.stringify("gone"), "0"]));
  const [question] = runQuestions(stopped);
  assert.equal(question.ref, "g1/body:requests[].folder");
  assert.deepEqual(question.form.default_elements, [[0]]);
  assert.equal(question.form.value, true);
  const answered = await run({ run_id: stopped.run_id, answers: { "g1/body:requests[].folder": { value: [null, "Files/raw"] } } });
  assert.deepEqual(defaultedRows(answered).map((entry) => [entry.elements, entry.value]), [[[[0]], "Tables/dbo"]]);
  assert.deepEqual((await confirmed(answered)).requests.map((entry) => entry.folder), ["Tables/dbo", "Files/raw"]);
});

test("no default is filled where more than one record has the identity, and the stop says how many it found", async (t) => {
  const { start } = await setup(t);
  const stopped = await start("fabric/71", each(["dup"]));
  assert.equal(stopped.error.code, "default_unavailable", JSON.stringify(stopped));
  assert.equal(asked(stopped, "g1/body:requests[].folder"), interleave(runsTexts.default_records, ["g1/body:requests[].folder" + interleave(runsTexts.default_elements, [JSON.stringify([[0]])]), "/v1/workspaces/{workspaceId}/folders (fabric/63)", JSON.stringify("dup"), "2"]));
  assert.equal(runQuestions(stopped)[0].form.default_elements, undefined);
});

test("a default without when fills every element of the request's list, joining a field and an input part", async (t) => {
  const { plan, internal, start, confirmed } = await setup(t);
  const answers = { "g1/body:holder": { value: "h1" }, "g1/body:tag": { value: "x" }, "g1/body:requests[].name": { value: ["a", "b"] } };
  const made = await plan("fabric/72", answers);
  assert.equal(made.runnable, true, JSON.stringify([made.questions, made.blocked]));
  assert.deepEqual(row(await internal("fabric/72", answers), "body:requests[].folder").binding.lookups.map((lookup) => lookup.at), [[0], [1]]);
  assert.deepEqual((await confirmed(await start("fabric/72", answers))).requests.map((entry) => entry.folder), ["one-x", "one-x"]);
});

test("a required field the record lacks fills no default, and the stop names the field", async (t) => {
  const { start } = await setup(t);
  const stopped = await start("fabric/72", { "g1/body:holder": { value: "h3" }, "g1/body:tag": { value: "x" }, "g1/body:requests[].name": { value: ["a"] } });
  assert.equal(stopped.error.code, "default_unavailable", JSON.stringify(stopped));
  assert.equal(asked(stopped, "g1/body:requests[].folder"), interleave(runsTexts.default_field, ["g1/body:requests[].folder" + interleave(runsTexts.default_elements, [JSON.stringify([[0]])]), "Three", "/v1/workspaces/{workspaceId}/folders (fabric/63)", "label"]));
});

test("every optional field absent joins to nothing, so no default is filled and the input is asked", async (t) => {
  const { start, confirmed } = await setup(t);
  const stopped = await start("fabric/74", { "g1/body:holder": { value: "h4" } });
  assert.equal(stopped.error.code, "default_unavailable", JSON.stringify(stopped));
  assert.equal(asked(stopped, "g1/body:folder"), interleave(runsTexts.default_field, ["g1/body:folder", "Four", "/v1/workspaces/{workspaceId}/folders (fabric/63)", "schema, label"]));
  assert.equal((await confirmed(await start("fabric/74", { "g1/body:holder": { value: "h1" } }))).folder, "dbo/one");
});

test("a when outside the list applies to every element once that input is named in its list", async (t) => {
  const { plan, internal, start, confirmed } = await setup(t);
  const answers = { "g1/body:target": { match: { name: "orders" } }, "g1/body:holder": { value: "h2" }, "g1/body:requests[].name": { value: ["a", "b"] } };
  const made = await plan("fabric/73", answers);
  assert.equal(made.runnable, true, JSON.stringify([made.questions, made.blocked]));
  assert.deepEqual(row(await internal("fabric/73", answers), "body:requests[].folder").binding.lookups.map((lookup) => lookup.at), [[0], [1]]);
  assert.deepEqual((await confirmed(await start("fabric/73", answers))).requests.map((entry) => entry.folder), ["Tables", "Tables"]);
  const stated = await internal("fabric/73", { ...answers, "g1/body:target": { value: "orders" } });
  assert.equal(row(stated, "body:requests[].folder").state, "unresolved");
});

test("with its list's lookup off, a default is neither filled nor offered", async (t) => {
  const off = await setup(t, []);
  const pending = formOf(await off.plan("fabric/75", { "g1/body:holder": { value: "u1" } }), "g1/body:folder");
  assert.equal(pending.default_when, undefined);
  const named = await off.internal("fabric/75", { "g1/body:holder": { value: "u1" }, "g1/body:target": { match: { name: "orders" } } });
  assert.equal(row(named, "body:folder").state, "unresolved");
  const on = await setup(t);
  assert.equal(formOf(await on.plan("fabric/75", { "g1/body:holder": { value: "u1" } }), "g1/body:folder").default_when, "g1/body:target");
  assert.equal(row(await on.internal("fabric/75", { "g1/body:holder": { value: "u1" }, "g1/body:target": { match: { name: "orders" } } }), "body:folder").state, "defaulted");
});

test("a list read only in part fills no default, even for the one record found, and the stop says the list was not read to its end", async (t) => {
  const { start } = await setup(t);
  const stopped = await start("fabric/77", { "g1/body:holder": { value: "h1" } });
  assert.equal(stopped.error.code, "default_unavailable", JSON.stringify(stopped));
  assert.equal(asked(stopped, "g1/body:folder"), interleave(runsTexts.default_incomplete, ["g1/body:folder", "/v1/workspaces/{workspaceId}/folders/page (fabric/76)", JSON.stringify("h1"), "1"]));
});

test("a value stated beside a default on a looked-up input is listed as unchecked, and with the default's list off a null element is refused as off", async (t) => {
  const answers = { "g1/body:holder": { value: "u1" }, "g1/body:requests[].name": { value: ["a", "b"] }, "g1/body:requests[].folder": { value: [null, "Files"] } };
  const on = await setup(t);
  const made = await on.plan("fabric/78", answers);
  assert.equal(made.runnable, true, JSON.stringify([made.questions, made.blocked]));
  assert.equal(row(await on.internal("fabric/78", answers), "body:requests[].folder").state, "defaulted");
  assert.deepEqual(rowsOf(made.unchecked), [{ ref: "g1/body:requests[].folder", value: ["Files"] }]);
  const off = await setup(t, []);
  await assert.rejects(off.plan("fabric/78", answers), (error) => error.code === "answer_form_invalid" && error.message.includes(interleave(planningErrors.reasons.default_off, ["/v1.0/users (microsoft-graph/1)"])));
});
