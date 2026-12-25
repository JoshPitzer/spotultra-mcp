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
import { candidateRows, runQuestions, settledRun } from "./support/runs.mjs";
import { formOf, inputEntries, optionalEntries, planOf, questionOf, rowsOf, stepEntries } from "./support/plan-groups.mjs";
import { offeredNames } from "./support/field-tree.mjs";

const shape = sourcesConfig.shape;
const texts = JSON.parse(await readFile(new URL("../config/planning/texts.json", import.meta.url), "utf8"));
const tenant = "11111111-2222-4333-8444-555555555555";
const workspace = "aaaaaaaa-0000-4000-8000-000000000001";
const signal = new AbortController().signal;
const lines = ["rule"];
const rules = {
  document: shape.documents.rules, kinds: Object.fromEntries(shape.vocabularies.kind.map((kind) => [kind, "meaning"])), meanings: "meanings", encoded: "encoded", if_omitted: "if_omitted",
  choices: lines, reading_a_list: lines, context: lines, scope: lines, matching: lines, sets: lines, hand_over: lines, same_record: lines, person: lines, content: lines, basis: "basis",
};
const text = (name, extra = {}) => ({ name, type: "string", ...extra });
const tables = "/v1/workspaces/{workspaceId}/tables";
const links = "/v1/workspaces/{workspaceId}/links";
const fabric = (id, operation, method, path, extra) => ({
  document: "operation-contract", plane: "Fabric", spotultra_id: id, operation, method, path, host: "api.fabric.microsoft.com", execution_identity: "delegated_only",
  path_parameters: { members: [text("workspaceId", { required: true, format: "uuid" })] }, ...extra,
});
const created = { variants: [{ status: 201, lifecycle: { kind: "terminal" }, root: { type: "object" }, members: [text("id", { always_present: false })] }] };
const contracts = {
  "fabric/61": fabric("61", "Tables_List", "GET", tables, {
    response: { variants: [{ status: 200, lifecycle: { kind: "terminal" }, root: { type: "object" }, members: [{ name: "value", type: "array", always_present: false, items: { type: "object", members: [text("name", { always_present: false }), text("location", { always_present: false })] } }] }] },
  }),
  "fabric/62": fabric("62", "Links_Create", "POST", links, {
    body: { required: true, root: { type: "object" }, additional_properties_allowed: false, members: [text("target.path", { required: true }), text("target.alias")], required_wrappers: [{ path: "target", when: "always" }] },
    response: created,
  }),
  "fabric/64": fabric("64", "Marks_Create", "POST", "/v1/workspaces/{workspaceId}/marks", { body: { required: true, root: { type: "object" }, additional_properties_allowed: false, members: [text("path", { required: true })] }, response: created }),
  "fabric/65": fabric("65", "Tables_ListPage", "GET", `${tables}/page`, {
    response: { variants: [{ status: 200, lifecycle: { kind: "terminal" }, root: { type: "object" }, members: [text("next_page_token", { always_present: false }), { name: "value", type: "array", always_present: false, items: { type: "object", members: [text("name", { always_present: false }), text("location", { always_present: false })] } }] }] },
  }),
  "fabric/67": fabric("67", "Tables_Create", "POST", `${tables}/new`, { body: { required: true, root: { type: "object" }, additional_properties_allowed: false, members: [text("name", { required: true })] }, response: { variants: [{ status: 201, lifecycle: { kind: "terminal" }, root: { type: "object" }, members: [text("name", { always_present: false })] }] } }),
  "fabric/68": fabric("68", "Marks_CreateNamed", "POST", "/v1/workspaces/{workspaceId}/namedMarks", { body: { required: true, root: { type: "object" }, additional_properties_allowed: false, members: [text("table", { required: true })] }, response: created }),
  "fabric/69": {
    document: "operation-contract", plane: "Fabric", spotultra_id: "69", operation: "Workspaces_List", method: "GET", path: "/v1/workspaces", host: "api.fabric.microsoft.com", execution_identity: "delegated_only",
    response: { variants: [{ status: 200, lifecycle: { kind: "terminal" }, root: { type: "object" }, members: [{ name: "value", type: "array", always_present: false, items: { type: "object", members: [text("id", { always_present: false, format: "uuid" }), text("displayName", { always_present: false })] } }] }] },
  },
  "fabric/70": fabric("70", "Links_CreateEach", "POST", "/v1/workspaces/{workspaceId}/eachLinks", { body: { required: true, root: { type: "object" }, additional_properties_allowed: false, members: [text("target.path", { required: true })], required_wrappers: [{ path: "target", when: "always" }] }, response: created }),
  "fabric/66": fabric("66", "Owners_Set", "POST", "/v1/workspaces/{workspaceId}/owners", { body: { required: true, root: { type: "object" }, additional_properties_allowed: false, members: [text("owner", { required: true })] }, response: created }),
  "microsoft-graph/1": {
    document: "operation-contract", plane: "Graph", spotultra_id: "1", operation: "Graph_ListUsers", method: "GET", path: "/v1.0/users", host: "graph.microsoft.com", execution_identity: "delegated_only",
    query_parameters: { members: [text("$select", { required: true, fixed_value: "id,displayName" })] },
    response: { variants: [{ status: 200, lifecycle: { kind: "terminal" }, root: { type: "object" }, members: [{ name: "value", type: "array", always_present: false, items: { type: "object", members: [text("id", { always_present: false }), text("displayName", { always_present: false })] } }] }] },
  },
};
const member = (name, required, kind, extra = {}) => ({ member: name, required, kind, basis: "rule:test", ...(required || kind === "runtime" ? {} : { if_omitted: { documented: false, basis: "rule:test" } }), ...extra });
const source = {
  operation: "fabric/61", collection: tables, scope: "caller", records: "response:value[]", identity: "response:value[].name", name: "response:value[].name",
  match_on: ["response:value[].name"], paging: { by: "none" }, context: [{ input: "path_parameters:workspaceId", from: "path_parameters:workspaceId" }],
  identity_part: { member: "response:value[].location", url_path_from: 2, url_scheme: "https" },
};
const paged = { ...source, operation: "fabric/65", collection: `${tables}/page`, paging: { by: "first-page-only", next: "response:next_page_token" } };
const users = { operation: "microsoft-graph/1", collection: "/v1.0/users", scope: "tenant", records: "response:value[]", identity: "response:value[].id", name: "response:value[].displayName", match_on: ["response:value[].displayName"], paging: { by: "none" } };
const tableList = (paging) => [{ records: "response:value[]", scope: "caller", paging, show: ["response:value[].name"], conditions: [{ member: "response:value[].name", compare: "value", applied: "after-reading" }] }];
const valueSources = {
  "fabric/61": { lists: tableList({ by: "none" }), members: [member("path_parameters:workspaceId", true, "person")] },
  "fabric/65": { lists: tableList({ by: "first-page-only", next: "response:next_page_token" }), members: [member("path_parameters:workspaceId", true, "person")] },
  "fabric/62": { members: [member("path_parameters:workspaceId", true, "person"), member("body:target.path", true, "person", { existing: "onelake-path", lookup: { source } }), member("body:target.alias", false, "person", { lookup: { source } })] },
  "fabric/64": { members: [member("path_parameters:workspaceId", true, "person"), member("body:path", true, "person", { lookup: { source: paged } })] },
  "fabric/67": { members: [member("path_parameters:workspaceId", true, "person"), member("body:name", true, "person")] },
  "fabric/68": { members: [member("path_parameters:workspaceId", true, "person"), member("body:table", true, "person", { lookup: { source: { ...source, identity_part: undefined, handed_over_by: [{ operation: "fabric/67", returns: "response:name" }] } } })] },
  "fabric/69": { lists: [{ records: "response:value[]", scope: "caller", paging: { by: "none" }, show: ["response:value[].displayName"], conditions: [{ member: "response:value[].displayName", compare: "value", applied: "after-reading" }] }], members: [] },
  "fabric/70": {
    members: [
      member("path_parameters:workspaceId", true, "identity", { source: { operation: "fabric/69", collection: "/v1/workspaces", scope: "caller", records: "response:value[]", identity: "response:value[].id", name: "response:value[].displayName", match_on: ["response:value[].displayName"], paging: { by: "none" } } }),
      member("body:target.path", true, "person", { lookup: { source } }),
    ],
  },
  "fabric/66": { members: [member("path_parameters:workspaceId", true, "person"), member("body:owner", true, "person", { lookup: { source: users } })] },
  "microsoft-graph/1": {
    lists: [{ records: "response:value[]", scope: "tenant", paging: { by: "none" }, show: ["response:value[].displayName"], conditions: [{ member: "response:value[].displayName", compare: "value", applied: "after-reading" }] }],
    members: [member("query_parameters:$select", true, "fixed_values", { source: { fixed_value: "id,displayName" } })],
  },
};
const listed = [
  { name: "Customer", location: `https://onelake.dfs.fabric.microsoft.com/${workspace}/item/Tables/dbo/Customer` },
  { name: "scratch", location: `https://onelake.dfs.fabric.microsoft.com/${workspace}/item/Tables/scratch` },
  { name: "Spaced", location: `https://onelake.dfs.fabric.microsoft.com/${workspace}/item/Tables/dbo/Order%20Lines` },
  { name: "Elsewhere", location: `abfss://${workspace}@onelake.dfs.fabric.microsoft.com/item/Tables/dbo/Elsewhere` },
];

async function setup(t, granted = []) {
  const root = await mkdtemp(join(tmpdir(), "person-lookup-corpus-"));
  const downloads = await mkdtemp(join(tmpdir(), "person-lookup-downloads-"));
  t.after(() => Promise.all([rm(root, { recursive: true, force: true }), rm(downloads, { recursive: true, force: true })]));
  const ids = {};
  for (const [key, document] of Object.entries(contracts)) {
    const [plane, id] = key.split("/");
    (ids[plane] ??= {})[id] = { path: "spec.json", last_updated: "2026-01-01T00:00:00Z" };
    await write(root, `${key}/operation-contract/operation-contract.json`, document);
    await write(root, `${key}/operation-contract/operation-contract-value-source.json`, { document: shape.documents.operation, plane: document.plane, spotultra_id: id, rules: "value-source-rules.json", ...valueSources[key] });
    await write(root, `${key}/operation-contract/operation-contract-value-directory.json`, { document: "operation-contract-value-directory", plane: document.plane, spotultra_id: id, members: [] });
    await write(root, `${key}/what-it-does.md`, `---\ncapability: onelake/links/${document.operation.toLowerCase()}\npath: ${document.path}\n---\n\n## What it does\n\n${document.operation}.\n`);
    await write(root, `${key}/search-terms.md`, `## Search terms\n\n1. ${document.operation}\n`);
  }
  await writePermissions(root, contracts, { "microsoft-graph/1": ["User.Read.All"] });
  await write(root, "index.json", { ids });
  await copyServiceDiagnostics(root);
  await write(root, sourcesConfig.layout.rules_file, rules);
  const state = { reads: 0, sent: [] };
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const runtime = await createApiOperationsRuntime({
    corpus_root: root, downloads_root: downloads, invocation: async () => ({ tenant_id: tenant, account_id: "tester" }),
    credentials: { acquire: async () => "test-token", optional: async () => granted },
    fetch: async (address, init) => {
      if (init.method === "GET" && new URL(String(address)).pathname === "/v1/workspaces") return json({ value: [{ id: workspace, displayName: "Sales" }, { id: "aaaaaaaa-0000-4000-8000-000000000009", displayName: "Finance" }] });
      if (init.method === "GET") { state.reads += 1; return json({ value: listed, ...(state.next !== undefined && String(address).includes("/page") ? { next_page_token: state.next } : {}) }); }
      state.sent.push(JSON.parse(typeof init.body === "string" ? init.body : Buffer.from(init.body).toString("utf8")));
      return json({ id: "ffffffff-0000-4000-8000-000000000009" }, 201);
    },
  });
  t.after(() => runtime.close());
  return { state, runtime, plan: (request) => operationHandlers.operation_plan(runtime, request, signal), run: (request) => settledRun(runtime, request, signal) };
}

const create = (path) => ({ goal: { operations: ["fabric/62"] }, answers: { "g1/path_parameters:workspaceId": { value: workspace }, ...(path === undefined ? {} : { "g1/body:target.path": path }) } });
const sent = async (t, path) => {
  const { run, state } = await setup(t);
  const pending = await run(create(path));
  if (pending.status !== "needs_confirmation") return { status: pending.status, state, pending };
  await run({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  return { status: "completed", state };
};

test("a person input with a lookup is asked for a stated value or a record named with match", async (t) => {
  const { plan, runtime } = await setup(t);
  const asked = questionOf(await plan(create()), "g1/body:target.path");
  assert.equal(asked.form.value, true);
  assert.deepEqual(asked.form.match, ["name"]);
  assert.equal(asked.ask, undefined);
  const internal = (await planOf(runtime, create())).questions.find((entry) => entry.ref === "g1/body:target.path");
  assert.equal(internal.ask, [texts.source_lookup_ask[0], "target.path of Links_Create", texts.source_lookup_ask[1], `${tables} (fabric/61)`, texts.source_lookup_ask[2]].join(""));
});

test("a value the person states is sent exactly and the list is not read", async (t) => {
  const { plan, runtime } = await setup(t);
  const made = await plan(create({ value: "Files/raw/a.csv" }));
  assert.equal(made.runnable, true);
  assert.deepEqual(stepEntries(await planOf(runtime, create({ value: "Files/raw/a.csv" }))).map((step) => step.operation), ["fabric/62"]);
  const { state } = await sent(t, { value: "Files/raw/a.csv" });
  assert.deepEqual(state.sent, [{ target: { path: "Files/raw/a.csv" } }]);
  assert.equal(state.reads, 0);
});

test("a record named with match is looked up and its location's path is sent from the stated segment on", async (t) => {
  const { plan, runtime } = await setup(t);
  const made = await plan(create({ match: { name: "Customer" } }));
  assert.equal(made.runnable, true);
  const internal = await planOf(runtime, create({ match: { name: "Customer" } }));
  assert.deepEqual(stepEntries(internal).map((step) => [step.step, step.operation, step.role]), [["g1/body:target.path", "fabric/61", "lookup"], ["g1", "fabric/62", "goal"]]);
  assert.equal(inputEntries(internal).find((entry) => entry.ref === "g1/body:target.path").binding.kind, "select");
  for (const [name, path] of [["Customer", "Tables/dbo/Customer"], ["scratch", "Tables/scratch"], ["Spaced", "Tables/dbo/Order Lines"]]) {
    const { state } = await sent(t, { match: { name } });
    assert.deepEqual(state.sent, [{ target: { path } }], name);
  }
});

test("a record whose location has another scheme sends nothing: the run asks for the exact value instead", async (t) => {
  const { status, state, pending } = await sent(t, { match: { name: "Elsewhere" } });
  assert.equal(status, "needs_answer", JSON.stringify(pending.error ?? null));
  const [question] = runQuestions(pending);
  assert.deepEqual([question.ref, question.form.value, question.form.id], ["g1/body:target.path", true, undefined]);
  assert.equal(pending.error.code, "identity_unsendable");
  assert.ok(question.ask.includes("Elsewhere"));
  assert.ok(question.ask.includes("abfss://"));
  assert.deepEqual(state.sent, []);
});

const errors = JSON.parse(await readFile(new URL("../config/planning/errors.json", import.meta.url), "utf8"));
const refusal = async (promise) => { try { await promise; return undefined; } catch (error) { return error; } };
const owners = (owner) => ({ goal: { operations: ["fabric/66"] }, answers: { "g1/path_parameters:workspaceId": { value: workspace }, ...(owner === undefined ? {} : { "g1/body:owner": owner }) } });
const marks = (path) => ({ goal: { operations: ["fabric/64"] }, answers: { "g1/path_parameters:workspaceId": { value: workspace }, ...(path === undefined ? {} : { "g1/body:path": path }) } });
const offSays = (label, operation) => [texts.source_lookup_off[0], label, texts.source_lookup_off[1], operation, texts.source_lookup_off[2]].join("");

test("with the list's lookup off, the input is asked as a stated value and a match is refused", async (t) => {
  const { plan } = await setup(t);
  const asked = questionOf(await plan(owners()), "g1/body:owner");
  assert.equal(asked.ask, offSays("owner of Owners_Set", "microsoft-graph/1"));
  assert.equal(asked.form.match, undefined);
  const refused = await refusal(plan(owners({ match: { displayName: "Kelly" } })));
  assert.equal(refused?.code, errors.answers_refused.code);
  assert.ok(refused.message.includes(offSays("owner of Owners_Set", "microsoft-graph/1")));
  assert.equal((await plan(owners({ value: "kelly" }))).runnable, true);
  const { plan: granted } = await setup(t, ["User.Read.All"]);
  assert.deepEqual(formOf(await granted(owners()), "g1/body:owner").match, ["displayName"]);
});

test("an optional input with a lookup that is not answered is left out, with no question", async (t) => {
  const { plan, runtime } = await setup(t);
  const made = await plan(create({ value: "Files/raw/a.csv" }));
  assert.deepEqual(optionalEntries(await planOf(runtime, create({ value: "Files/raw/a.csv" }))).find((entry) => entry.ref === "g1/body:target.alias")?.kind, "person");
  assert.deepEqual(formOf(made, "g1/body:target.alias"), { value: true });
  assert.equal(rowsOf(made.questions).some((entry) => entry.ref === "g1/body:target.alias"), false);
});

test("a stated value of an input with a lookup is still checked, and a value the contract refuses points to match", async (t) => {
  const { plan } = await setup(t);
  const blank = await refusal(plan(create({ value: " " })));
  assert.equal(blank?.code, errors.answers_refused.code);
  assert.ok(blank.message.includes(errors.reasons.value_blank));
  const wrong = await refusal(plan(create({ value: 42 })));
  assert.equal(wrong?.code, errors.answers_refused.code);
  assert.ok(wrong.message.includes(errors.reasons.source_name_with_match));
  assert.deepEqual(offeredNames(wrong), ["name"]);
});

test("a first page without a next page token is the whole list, so one match is taken without a pick", async (t) => {
  const { state, runtime } = await setup(t);
  const pending = await settledRun(runtime, marks({ match: { name: "Customer" } }), signal);
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.error ?? pending.questions ?? null));
  await settledRun(runtime, { run_id: pending.run_id, confirm: pending.confirmation.digest }, signal);
  assert.deepEqual(state.sent, [{ path: "Tables/dbo/Customer" }]);
});

test("an input with a source lookup asks for a value or a match, and a record picked from a first page is sent by its path", async (t) => {
  const { plan, state, runtime } = await setup(t);
  state.next = "more";
  const asked = (await planOf(runtime, marks())).questions.find((entry) => entry.ref === "g1/body:path");
  assert.deepEqual([asked.kind, asked.answer_forms.match], ["person", ["name"]]);
  assert.deepEqual(formOf(await plan(marks()), "g1/body:path").match, ["name"]);
  assert.equal(asked.ask, [texts.source_lookup_ask[0], "path of Marks_Create", texts.source_lookup_ask[1], `${tables}/page (fabric/65)`, texts.source_lookup_ask[2]].join(""));
  const request = marks({ match: { name: "Customer" } });
  assert.equal((await plan(request)).runnable, true);
  const pending = await settledRun(runtime, request, signal);
  assert.equal(pending.status, "needs_answer");
  const [question] = runQuestions(pending);
  assert.deepEqual([question.ref, question.form.value, question.form.token], ["g1/body:path", true, true]);
  const candidate = candidateRows(pending, "g1/body:path").find((entry) => entry.name === "Customer");
  assert.equal(candidate.id, "Tables/dbo/Customer");
  const confirming = await settledRun(runtime, { run_id: pending.run_id, answers: { "g1/body:path": { token: candidate.token } } }, signal);
  assert.equal(confirming.status, "needs_confirmation", JSON.stringify(confirming.error));
  await settledRun(runtime, { run_id: pending.run_id, confirm: confirming.confirmation.digest }, signal);
  assert.deepEqual(state.sent, [{ path: "Tables/dbo/Customer" }]);
});


test("an input with a lookup may take the same record as another input reading the same list", async (t) => {
  const { plan, run, state } = await setup(t);
  const request = create({ match: { name: "Customer" } });
  request.answers["g1/body:target.alias"] = { same_as: "g1/body:target.path" };
  const made = await plan(request);
  assert.equal(made.runnable, true, JSON.stringify(made.questions));
  const pending = await run(request);
  await run({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.deepEqual(state.sent, [{ target: { path: "Tables/dbo/Customer", alias: "Tables/dbo/Customer" } }]);
});

test("an input with a lookup takes the value an earlier goal hands over, without being asked", async (t) => {
  const { plan, runtime } = await setup(t);
  const request = { goal: { operations: ["fabric/67", "fabric/68"] }, answers: { "g1/path_parameters:workspaceId": { value: workspace }, "g1/body:name": { value: "Fresh" }, "g2/path_parameters:workspaceId": { value: workspace } } };
  const made = await plan(request);
  assert.equal(rowsOf(made.questions).some((question) => question.ref === "g2/body:table"), false);
  assert.deepEqual(inputEntries(await planOf(runtime, request)).find((entry) => entry.ref === "g2/body:table").binding, { kind: "hand_over", step: "g1", returns: "response:name" });
});

test("a set whose records include one with no value to send stops and names it", async (t) => {
  const { run, state } = await setup(t);
  const stopped = await run(create({ set: "all" }));
  assert.equal(stopped.error?.code, "identity_unsendable", JSON.stringify(stopped));
  assert.ok(stopped.error.message.includes("Elsewhere"));
  assert.deepEqual(state.sent, []);
});

test("a pick offers only records with a value that can be sent", async (t) => {
  const { run, state } = await setup(t);
  state.next = "more";
  const pending = await run(marks({ match: { name: "Elsewhere" } }));
  assert.equal(pending.status, "needs_answer", JSON.stringify(pending.error ?? null));
  assert.equal(candidateRows(pending).some((entry) => entry.name === "Elsewhere"), false);
});

test("a record with no value to send, met while repeating over a set, is asked for that item", async (t) => {
  const { run, state } = await setup(t);
  const pending = await run({ goal: { operations: ["fabric/70"] }, answers: { "g1/path_parameters:workspaceId": { set: "all" }, "g1/body:target.path": { match: { name: "Elsewhere" } } } });
  assert.equal(pending.status, "needs_answer", JSON.stringify(pending.error ?? null));
  const [question] = runQuestions(pending);
  assert.equal(question.ref, "g1/body:target.path");
  assert.equal(pending.error.code, "identity_unsendable");
  assert.ok(question.ask.includes("Elsewhere") && question.ask.includes("abfss://"), question.ask);
  assert.deepEqual([question.form.value, question.form.id], [undefined, true]);
  assert.deepEqual(state.sent, []);
});
