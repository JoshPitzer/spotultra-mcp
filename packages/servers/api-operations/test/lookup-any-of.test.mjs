import { copyServiceDiagnostics } from "../../../../test/support/diagnostics-fixture.mjs";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { writeFixtureOperation, writeCorpusFile as write } from "./support/synthetic-corpus.mjs";
import { createApiOperationsRuntime } from "../dist/src/runtime.js";
import { operationHandlers } from "../dist/src/server/operations.js";
import { sourcesConfig } from "@spotultra/server-core";
import { candidateRows, runQuestions, settledRun, targetRows } from "./support/runs.mjs";
import { inputEntries, planOf, questionOf, rowsOf, stepEntries } from "./support/plan-groups.mjs";
import { refusedAs } from "./support/refusals.mjs";

const shape = sourcesConfig.shape;
const texts = JSON.parse(await readFile(new URL("../config/planning/texts.json", import.meta.url), "utf8"));
const errors = JSON.parse(await readFile(new URL("../config/planning/errors.json", import.meta.url), "utf8"));
const runTexts = JSON.parse(await readFile(new URL("../config/runs/texts.json", import.meta.url), "utf8"));
const tenant = "11111111-2222-4333-8444-555555555555";
const workspace = "aaaaaaaa-0000-4000-8000-000000000001";
const lake = "aaaaaaaa-0000-4000-8000-000000000002";
const signal = new AbortController().signal;
const lines = ["rule"];
const rules = {
  document: shape.documents.rules, kinds: Object.fromEntries(shape.vocabularies.kind.map((kind) => [kind, "meaning"])), meanings: "meanings", encoded: "encoded", if_omitted: "if_omitted",
  choices: lines, reading_a_list: lines, context: lines, scope: lines, matching: lines, sets: lines, hand_over: lines, same_record: lines, person: lines, content: lines, basis: "basis",
};
const uuid = (name, extra = {}) => ({ name, type: "string", format: "uuid", ...extra });
const text = (name, extra = {}) => ({ name, type: "string", ...extra });
const returned = (members) => members.map((member) => ({ ...member, always_present: false }));
const created = { variants: [{ status: 201, lifecycle: { kind: "terminal" }, root: { type: "object" }, members: returned([uuid("id")]) }] };
const body = (members) => ({ required: true, root: { type: "object" }, additional_properties_allowed: false, members });
const fabric = (id, operation, method, path, extra) => ({
  document: "operation-contract", plane: "Fabric", spotultra_id: id, operation, method, path, host: "api.fabric.microsoft.com", execution_identity: "delegated_only",
  path_parameters: { members: [...path.matchAll(/\{([^}]+)\}/gu)].map((match) => uuid(match[1], { required: true })) }, ...extra,
});
const tables = "/v1/workspaces/{workspaceId}/items/{itemId}/tables";
const files = "/v1/workspaces/{workspaceId}/files";
const schemasPath = "/v1/workspaces/{workspaceId}/items/{itemId}/schemas";
const continuation = { by: "continuation", token: "header:x-ms-continuation", token_query_parameter: "continuation" };
const contracts = {
  "fabric/60": fabric("60", "Schemas_List", "GET", schemasPath, {
    query_parameters: { members: [text("continuation", { required: false })] },
    response: { variants: [{ status: 200, lifecycle: { kind: "terminal" }, root: { type: "object" }, members: [{ name: "schemas", type: "array", always_present: false, items: { type: "object", members: returned([text("name")]) } }], headers: { members: [text("x-ms-continuation", { always_present: false })] } }] },
  }),
  "fabric/61": fabric("61", "Tables_List", "GET", tables, {
    query_parameters: { members: [text("schema_name", { required: true })] },
    response: { variants: [{ status: 200, lifecycle: { kind: "terminal" }, root: { type: "object" }, members: [text("next_page_token", { always_present: false }), { name: "tables", type: "array", always_present: false, items: { type: "object", members: returned([text("name"), text("schema_name"), text("storage_location")]) } }] }] },
  }),
  "fabric/72": fabric("72", "Files_List", "GET", files, {
    query_parameters: { members: [text("directory", { required: false }), { name: "recursive", type: "boolean", required: true }, text("continuation", { required: false })] },
    response: { variants: [{ status: 200, lifecycle: { kind: "terminal" }, root: { type: "object" }, members: [{ name: "paths", type: "array", always_present: false, items: { type: "object", members: returned([text("name"), text("lastModified"), { name: "isDirectory", type: "boolean" }]) } }], headers: { members: [text("x-ms-continuation", { always_present: false })] } }] },
  }),
  "fabric/62": fabric("62", "Links_Create", "POST", "/v1/workspaces/{workspaceId}/links", {
    body: body([uuid("target.itemId", { required: true }), text("target.path", { required: true })]), response: created,
  }),
  "fabric/63": fabric("63", "Links_CreateMany", "POST", "/v1/workspaces/{workspaceId}/manyLinks", {
    body: body([{ name: "requests", type: "array", required: true, items: { type: "object", members: [uuid("itemId", { required: true }), text("path", { required: true })] } }]), response: created,
  }),
  "fabric/64": fabric("64", "TableLinks_Create", "POST", "/v1/workspaces/{workspaceId}/items/{itemId}/tableLinks", {
    body: body([{ name: "paths", type: "array", required: true, items: { type: "string" } }]), response: created,
  }),
};
const member = (name, required, kind, extra = {}) => ({ member: name, required, kind, basis: "rule:test", ...(required || kind === "runtime" ? {} : { if_omitted: { documented: false, basis: "rule:test" } }), ...extra });
const schemaSource = {
  operation: "fabric/60", collection: schemasPath, scope: "caller", records: "response:schemas[]", identity: "response:schemas[].name", name: "response:schemas[].name", match_on: ["response:schemas[].name"], paging: continuation,
  context: [{ input: "path_parameters:workspaceId", from: "path_parameters:workspaceId" }, { input: "path_parameters:itemId", from: "path_parameters:itemId" }],
};
const tableSource = (item, schemaAbsent, first) => ({
  operation: "fabric/61", collection: tables, scope: "caller", records: "response:tables[]", identity: "response:tables[].name", name: "response:tables[].name",
  match_on: ["response:tables[].name", "response:tables[].schema_name", "response:tables[].storage_location"], paging: { by: "first-page-only", next: "response:next_page_token" },
  context: [{ input: "path_parameters:workspaceId", from: "path_parameters:workspaceId" }, { input: "path_parameters:itemId", from: item }, { input: "query_parameters:schema_name", from_match: "response:tables[].schema_name", when_absent: schemaAbsent, ...(first === undefined ? {} : { first_value: first }) }],
  identity_part: { member: "response:tables[].storage_location", url_path_from: 2, url_scheme: "https" },
});
const fileSource = (item, tail) => ({
  operation: "fabric/72", collection: files, scope: "caller", records: "response:paths[]", identity: "response:paths[].name", name: "response:paths[].name",
  match_on: ["response:paths[].name", "response:paths[].lastModified"], paging: continuation,
  context: [{ input: "path_parameters:workspaceId", from: "path_parameters:workspaceId" }, { input: "query_parameters:directory", from: item, suffix: "/Files" }, { input: "query_parameters:recursive", value: true }],
  identity_part: { member: "response:paths[].name", path_from: 1, ...(tail ? { match_tail: true } : {}) },
});
const listOf = (shown) => [{ records: shown.split("[]")[0] + "[]", scope: "caller", paging: { by: "none" }, show: [shown], conditions: [{ member: shown, compare: "value", applied: "after-reading" }] }];
const workspaceMember = member("path_parameters:workspaceId", true, "person");
const schemaMember = { search: { kind: "identity", extra: { source: schemaSource } }, invalid: { kind: "person", extra: {} } };
const valueSourcesFor = ({ search, schema = search ? "search" : undefined, schemaRequired = true, tail = true, first }) => {
  const schemaAbsent = search ? "search-each" : "resolve-independently";
  const schemaKind = schemaMember[schema] ?? { kind: "person", extra: {} };
  return {
    "fabric/60": { lists: [{ ...listOf("response:schemas[].name")[0], paging: continuation }], members: [workspaceMember, member("path_parameters:itemId", true, "person"), member("query_parameters:continuation", false, "runtime", { source: { handled_by: "paging" } })] },
    "fabric/61": { lists: [{ ...listOf("response:tables[].name")[0], paging: { by: "first-page-only", next: "response:next_page_token" } }], members: [workspaceMember, member("path_parameters:itemId", true, "person"), member("query_parameters:schema_name", schemaRequired, schemaKind.kind, schemaKind.extra)] },
    "fabric/72": {
      lists: [{ ...listOf("response:paths[].name")[0], conditions: [...listOf("response:paths[].name")[0].conditions, { member: "response:paths[].isDirectory", compare: "fixed_values", values: [false, true], applied: "after-reading" }], paging: continuation }],
      members: [workspaceMember, member("query_parameters:directory", false, "person"), member("query_parameters:recursive", true, "fixed_values", { source: { values: [false, true] } }), member("query_parameters:continuation", false, "runtime", { source: { handled_by: "paging" } })],
    },
    "fabric/62": { members: [workspaceMember, member("body:target.itemId", true, "person"), member("body:target.path", true, "person", { lookup: { any_of: [tableSource("body:target.itemId", schemaAbsent, first), fileSource("body:target.itemId", tail)] } })] },
    "fabric/63": { members: [workspaceMember, member("body:requests[].itemId", true, "person"), member("body:requests[].path", true, "person", { lookup: { any_of: [tableSource("body:requests[].itemId", schemaAbsent, first), fileSource("body:requests[].itemId", tail)] } })] },
    "fabric/64": { members: [workspaceMember, member("path_parameters:itemId", true, "person"), member("body:paths", true, "identity", { source: tableSource("path_parameters:itemId", schemaAbsent, first), many: { element: "each paths entry", fill: "either" } })] },
  };
};

async function setup(t, variant = {}) {
  const valueSources = valueSourcesFor(variant);
  const root = await mkdtemp(join(tmpdir(), "any-of-corpus-"));
  const downloads = await mkdtemp(join(tmpdir(), "any-of-downloads-"));
  t.after(() => Promise.all([rm(root, { recursive: true, force: true }), rm(downloads, { recursive: true, force: true })]));
  const ids = {};
  for (const [key, document] of Object.entries(contracts)) {
    const [plane, id] = key.split("/");
    (ids[plane] ??= {})[id] = { path: "spec.json", last_updated: "2026-01-01T00:00:00Z" };
    await writeFixtureOperation(root, key, document);
    await write(root, `${key}/operation-contract/operation-contract-value-source.json`, { document: shape.documents.operation, plane: document.plane, spotultra_id: id, rules: "value-source-rules.json", ...valueSources[key] });
    await write(root, `${key}/operation-contract/operation-contract-value-directory.json`, { document: "operation-contract-value-directory", plane: document.plane, spotultra_id: id, members: [] });
    await write(root, `${key}/what-it-does.md`, `---\ncapability: onelake/anyof/${document.operation.toLowerCase()}\npath: ${document.path}\n---\n\n## What it does\n\n${document.operation}.\n`);
    await write(root, `${key}/search-terms.md`, `## Search terms\n\n1. ${document.operation}\n`);
  }
  await write(root, "index.json", { ids });
  await copyServiceDiagnostics(root);
  await write(root, sourcesConfig.layout.rules_file, rules);
  const state = { reads: [], sent: [], nextPage: undefined, loop: false, endless: false, failLater: false, paths: undefined, schemas: ["dbo", "sales"], schemasFailLater: false, tables: undefined, tablesFail: undefined };
  const json = (value, headers = {}, status = 200) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json", ...headers } });
  const runtime = await createApiOperationsRuntime({
    corpus_root: root, downloads_root: downloads, invocation: async () => ({ tenant_id: tenant, account_id: "tester" }),
    credentials: { acquire: async () => "test-token", optional: async () => [] },
    fetch: async (address, init) => {
      const url = new URL(String(address));
      if (init.method === "GET") state.reads.push(url.pathname + url.search);
      if (init.method === "GET" && url.pathname.endsWith("/schemas")) {
        const later = url.searchParams.get("continuation") !== null;
        if (later && state.schemasFailLater) return json({ error: { code: "Busy" } }, {}, 500);
        return json({ schemas: later ? [] : state.schemas.map((name) => ({ name })) }, !later && state.schemasFailLater ? { "x-ms-continuation": "schemas-2" } : {});
      }
      if (init.method === "GET" && url.pathname.endsWith("/tables")) {
        const schemaName = url.searchParams.get("schema_name");
        if (schemaName === state.tablesFail) return json({ error: { code: "Busy" } }, {}, 500);
        const names = state.tables === undefined ? ["customer"] : state.tables[schemaName] ?? [];
        const listed = state.tables === undefined ? "dbo" : schemaName;
        return json({ tables: names.map((name) => ({ name, schema_name: listed, storage_location: `https://onelake.dfs.fabric.microsoft.com/${workspace}/${lake}/Tables/${listed}/${name}` })), ...(state.nextPage === undefined ? {} : { next_page_token: state.nextPage }) });
      }
      if (init.method === "GET" && url.pathname.endsWith("/files")) {
        const continuation = url.searchParams.get("continuation");
        if (state.paths !== undefined) return json({ paths: state.paths.map((name) => ({ name: `${lake}/${name}`, lastModified: "x", isDirectory: false })) });
        if (state.endless) return json({ paths: [{ name: `${lake}/Files/p${state.reads.length}.csv`, lastModified: "x", isDirectory: false }] }, { "x-ms-continuation": `page-${state.reads.length}` });
        if (state.failLater && continuation !== null) return json({ error: { code: "Busy" } }, {}, 500);
        const first = state.loop || continuation === null;
        return json({ paths: first ? [{ name: `${lake}/Files/landing`, lastModified: "x" }] : [{ name: `${lake}/Files/landing/Sales.csv`, lastModified: "y" }] }, first ? { "x-ms-continuation": "page-2" } : {});
      }
      state.sent.push(JSON.parse(typeof init.body === "string" ? init.body : Buffer.from(init.body).toString("utf8")));
      return json({ id: "ffffffff-0000-4000-8000-000000000009" }, {}, 201);
    },
  });
  t.after(() => runtime.close());
  const plan = (request) => operationHandlers.operation_plan(runtime, request, signal);
  const run = (request) => settledRun(runtime, request, signal);
  const sent = async (request) => {
    let view = await run(request);
    assert.equal(view.status, "needs_confirmation", JSON.stringify(view.error ?? view.questions ?? null));
    view = await run({ run_id: view.run_id, confirm: view.confirmation.digest });
    return state.sent;
  };
  const steps = async (request) => stepEntries(await planOf(runtime, request));
  const inputs = async (request) => inputEntries(await planOf(runtime, request));
  return { state, plan, run, sent, runtime, steps, inputs };
}

const tablesKey = "fabric/61 response:tables[]";
const filesKey = "fabric/72 response:paths[]";
const link = (path, extra = {}) => ({ goal: { operations: ["fabric/62"] }, answers: { "g1/path_parameters:workspaceId": { value: workspace }, "g1/body:target.itemId": { value: lake }, ...(path === undefined ? {} : { "g1/body:target.path": path }), ...extra } });
const refusal = async (promise) => { try { await promise; return undefined; } catch (error) { return error; } };
const refsOf = (reply) => rowsOf(reply.questions).map((entry) => entry.ref);
const incomplete = (view, reason, pages) => {
  assert.equal(view.error?.code, "list_incomplete", JSON.stringify(view.error ?? view.questions ?? null));
  assert.ok(view.error.message.includes(runTexts.stop_reasons[reason]), view.error.message);
  if (pages !== undefined) assert.ok(view.error.message.includes(`${runTexts.list_incomplete[2]}${pages}${runTexts.list_incomplete[3]}`), view.error.message);
};
const failedRead = (view) => assert.deepEqual([view.status, view.error], ["stopped", { code: "failed", message: "Reading fabric/61 failed: HTTP 500, code Busy." }], JSON.stringify(view));
const firstPageAsked = (view) => assert.ok(runQuestions(view)[0].ask.includes(runTexts.first_page_only), runQuestions(view)[0].ask);

test("an unanswered lookup over several lists offers every list's match members", async (t) => {
  const { plan, runtime } = await setup(t);
  const asked = questionOf(await plan(link()), "g1/body:target.path");
  assert.equal(asked.form.match, undefined);
  assert.deepEqual(asked.form.match_by_list, { [tablesKey]: ["name", "schema_name", "storage_location"], [filesKey]: ["name", "lastModified"] });
  assert.equal(asked.ask, undefined);
  const internal = (await planOf(runtime, link())).questions.find((entry) => entry.ref === "g1/body:target.path");
  assert.ok(internal.ask.startsWith(texts.any_of_lookup_ask[0] + "target.path of Links_Create" + texts.any_of_lookup_ask[1]));
});

test("a match that states a member only the tables list has reads that list once, with the stated schema, and needs no pick", async (t) => {
  const { plan, sent, state, steps } = await setup(t);
  const request = link({ match: { name: "customer", schema_name: "dbo" } });
  const made = await plan(request);
  assert.equal(made.runnable, true, JSON.stringify(made.questions));
  assert.deepEqual((await steps(request)).filter((step) => step.role === "lookup").map((step) => step.operation), ["fabric/61"]);
  assert.deepEqual(await sent(request), [{ target: { itemId: lake, path: "Tables/dbo/customer" } }]);
  assert.deepEqual(state.reads, [`/v1/workspaces/${workspace}/items/${lake}/tables?schema_name=dbo`]);
});

const directory = encodeURIComponent(`${lake}/Files`);
const fileReads = [`/v1/workspaces/${workspace}/files?directory=${directory}&recursive=true`, `/v1/workspaces/${workspace}/files?directory=${directory}&recursive=true&continuation=page-2`];
const schema = { "g1/body:target.path/query_parameters:schema_name": { value: "dbo" } };

test("a match that fits several lists asks no list question: the run reads each list and uses the one record found", async (t) => {
  const { plan, sent, state, steps } = await setup(t);
  const request = link({ match: { name: "Files/landing/sales.csv" } }, schema);
  const made = await plan(request);
  assert.equal(made.runnable, true, JSON.stringify(made.questions));
  assert.equal(made.questions, undefined);
  assert.deepEqual((await steps(request)).filter((step) => step.role === "lookup").map((step) => [step.step, step.operation]).sort(), [["g1/body:target.path", "fabric/61"], [`g1/body:target.path/list:${filesKey}`, "fabric/72"]]);
  assert.equal(made.searched, undefined);
  assert.deepEqual(await sent(request), [{ target: { itemId: lake, path: "Files/landing/Sales.csv" } }]);
  assert.deepEqual(state.reads, [`/v1/workspaces/${workspace}/items/${lake}/tables?schema_name=dbo`, ...fileReads]);
});

test("a match that fits several lists, with a record in only one of them, takes that record and shows its own list", async (t) => {
  const { run, state } = await setup(t);
  const pending = await run(link({ match: { name: "customer" } }, schema));
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.error ?? pending.questions ?? null));
  const target = targetRows(pending).find((entry) => entry.ref === "g1/body:target.path");
  assert.deepEqual([target.id, target.list], ["Tables/dbo/customer", undefined]);
  assert.deepEqual(state.reads, [`/v1/workspaces/${workspace}/items/${lake}/tables?schema_name=dbo`, ...fileReads]);
});

test("a branch answer still chooses the list explicitly, and an unknown branch is refused", async (t) => {
  const { plan, sent, state, steps } = await setup(t);
  const request = link({ match: { name: "Files/landing/sales.csv" } }, { "g1/body:target.path/list:": { branch: filesKey } });
  const made = await plan(request);
  assert.equal(made.runnable, true);
  assert.deepEqual((await steps(request)).filter((step) => step.role === "lookup").map((step) => step.operation), ["fabric/72"]);
  assert.deepEqual(await sent(request), [{ target: { itemId: lake, path: "Files/landing/Sales.csv" } }]);
  assert.deepEqual(state.reads, fileReads);
  const wrong = await refusal(plan(link({ match: { name: "x" } }, { "g1/body:target.path/list:": { branch: "fabric/9" } })));
  assert.ok(wrong?.message.includes(errors.reasons.lookup_list_branch));
});

test("a match on a member no list holds is refused, naming each list's members", async (t) => {
  const { plan } = await setup(t);
  const refused = await refusal(plan(link({ match: { owner: "me" } })));
  assert.ok(refused?.message.includes(errors.reasons.lookup_any_of_none[0]));
});

test("without the schema in the match, the tables list's schema is asked on its own step", async (t) => {
  const { plan } = await setup(t);
  const made = await plan(link({ match: { name: "customer", storage_location: "Tables/dbo/customer" } }));
  assert.ok(refsOf(made).includes("g1/body:target.path/query_parameters:schema_name"));
});

test("a pick on a first page of a lookup over several lists keeps its list when only the token is sent back", async (t) => {
  const { run, state } = await setup(t);
  state.nextPage = "more";
  const pending = await run(link({ match: { name: "customer", schema_name: "dbo" } }));
  assert.equal(pending.status, "needs_answer", JSON.stringify(pending.error ?? null));
  const [question] = runQuestions(pending);
  assert.deepEqual([question.ref, question.form.value, question.form.with], ["g1/body:target.path", true, undefined]);
  const [{ token }] = candidateRows(pending, "g1/body:target.path");
  const confirming = await run({ run_id: pending.run_id, answers: { "g1/body:target.path": { token } } });
  assert.equal(confirming.status, "needs_confirmation", JSON.stringify(confirming.error ?? confirming.questions ?? null));
});

test("elements choose their lists one by one, and an answer for the lookup's own inputs at the member covers every element", async (t) => {
  const { plan, steps, inputs } = await setup(t);
  const request = (extra) => ({
    goal: { operations: ["fabric/63"] },
    answers: { "g1/path_parameters:workspaceId": { value: workspace }, "g1/body:requests": { each: [{ itemId: lake, path: { match: { name: "customer", storage_location: "Tables/dbo/customer" } } }, { itemId: lake, path: { match: { name: "landing" } } }, { itemId: lake, path: { match: { lastModified: "y" } } }] }, ...extra },
  });
  const asked = await plan(request({}));
  assert.deepEqual(refsOf(asked).sort(), ["g1/body:requests[].path/each:0/query_parameters:schema_name", "g1/body:requests[].path/each:1/query_parameters:schema_name"]);
  const pooled = await plan(request({ "g1/body:requests[].path/query_parameters:schema_name": { value: "dbo" } }));
  assert.equal(pooled.runnable, true, JSON.stringify(pooled.questions));
  assert.deepEqual((await steps(request({ "g1/body:requests[].path/query_parameters:schema_name": { value: "dbo" } }))).filter((step) => step.role === "lookup" && step.step.includes("/each:1")).map((step) => [step.step, step.operation]).sort(), [["g1/body:requests[].path/each:1", "fabric/61"], [`g1/body:requests[].path/each:1/list:${filesKey}`, "fabric/72"]]);
  const pinned = request({ "g1/body:requests[].path/each:1/list:": { branch: filesKey }, "g1/body:requests[].path/query_parameters:schema_name": { value: "dbo" } });
  const made = await plan(pinned);
  assert.equal(made.runnable, true, JSON.stringify(made.questions));
  assert.deepEqual((await steps(pinned)).filter((step) => step.role === "lookup").map((step) => [step.step, step.operation]), [["g1/body:requests[].path/each:0", "fabric/61"], ["g1/body:requests[].path/each:1", "fabric/72"], ["g1/body:requests[].path/each:2", "fabric/72"]]);
  assert.equal((await inputs(pinned)).find((entry) => entry.ref === "g1/body:requests[].path/each:0/query_parameters:schema_name")?.binding?.value, "dbo");
});

test("a list that hands back a continuation it already gave is read as incomplete, not followed again", async (t) => {
  const { run, state } = await setup(t);
  state.loop = true;
  const stopped = await run(link({ match: { name: "Files/landing" } }, { "g1/body:target.path/list:": { branch: filesKey } }));
  incomplete(stopped, "repeated_pagination_continuation");
  assert.equal(state.reads.length, 2);
});

test("a set over several lists is fitted by each list's own conditions, not only by its match members", async (t) => {
  const { plan, steps } = await setup(t);
  const made = await plan(link({ set: { where: { isDirectory: false } } }));
  assert.equal(refsOf(made).includes("g1/body:target.path/list:"), false, JSON.stringify(made.questions));
  assert.deepEqual((await steps(link({ set: { where: { isDirectory: false } } }))).filter((step) => step.role === "selection").map((step) => step.operation), ["fabric/72"]);
});

test("a list read stops at the page cap as incomplete", async (t) => {
  const { run, state } = await setup(t);
  state.endless = true;
  const stopped = await run(link({ match: { name: "Files/p1.csv" } }, { "g1/body:target.path/list:": { branch: filesKey } }));
  incomplete(stopped, "max_pages", 1000);
  assert.equal(state.reads.length, 1000);
});

test("a later page that fails ends the read as incomplete, keeping the pages read", async (t) => {
  const { run, state } = await setup(t);
  state.failLater = true;
  const stopped = await run(link({ match: { name: "Files/landing" } }, { "g1/body:target.path/list:": { branch: filesKey } }));
  incomplete(stopped, "page_refused", 1);
});

const sameNames = ["Files/raw/sales.csv", "Files/other/sales.csv"];

test("a Files entry is found by a trailing run of whole segments of its path, compared as names", async (t) => {
  for (const name of ["raw/sales.csv", "Files/raw/sales.csv", " RAW/Sales.CSV "]) {
    const { run, state } = await setup(t);
    state.paths = sameNames;
    const pending = await run(link({ match: { name } }, schema));
    assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.error ?? pending.questions ?? null));
    const target = targetRows(pending).find((entry) => entry.ref === "g1/body:target.path");
    assert.deepEqual([target.id, target.list], ["Files/raw/sales.csv", undefined], name);
  }
});

test("a trailing name that fits several Files entries gives them as candidates, and a partial segment fits none", async (t) => {
  const { run, state } = await setup(t);
  state.paths = sameNames;
  const several = await run(link({ match: { name: "sales.csv" } }, schema));
  assert.equal(several.status, "needs_answer", JSON.stringify(several.error ?? null));
  assert.deepEqual(runQuestions(several).map((question) => question.ref), ["g1/body:target.path"]);
  assert.deepEqual(candidateRows(several, "g1/body:target.path").map((candidate) => candidate.id).sort(), ["Files/other/sales.csv", "Files/raw/sales.csv"]);
  const partial = await run(link({ match: { name: "ales.csv" } }, schema));
  assert.equal(partial.status, "needs_answer", JSON.stringify(partial.error ?? null));
  assert.equal(partial.error.code, "no_match");
  assert.equal(partial.candidates, undefined);
  assert.deepEqual(state.sent, []);
});

const schemaRef = "g1/body:target.path/query_parameters:schema_name";
const filesLabel = `${files} (fabric/72)`;
const tablesLabel = `${tables} (fabric/61)`;
const tablesOnly = { "g1/body:target.path/list:": { branch: tablesKey } };
const schemaReads = (state) => state.reads.filter((read) => read.includes("/schemas"));
const tableReads = (state) => state.reads.filter((read) => read.includes("/tables"));

test("a table named without its schema is searched in every schema the schemas list holds, reading each list once", async (t) => {
  const { run, state } = await setup(t, { search: true });
  state.tables = { dbo: [], sales: ["customer"] };
  const pending = await run(link({ match: { name: "customer" } }, tablesOnly));
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.error ?? pending.questions ?? null));
  assert.equal(targetRows(pending).find((entry) => entry.ref === "g1/body:target.path").id, "Tables/sales/customer");
  assert.equal(schemaReads(state).length, 1);
  assert.deepEqual(tableReads(state).map((read) => new URL(read, "https://x").searchParams.get("schema_name")), ["dbo", "sales"]);
});

const schemaOf = (read) => new URL(read, "https://x").searchParams.get("schema_name");
const searchOrder = (state) => state.reads.filter((read) => read.includes("/schemas") || read.includes("/tables")).map((read) => read.includes("/schemas") ? "schemas" : schemaOf(read));
const targetOf = (view) => targetRows(view).find((entry) => entry.ref === "g1/body:target.path").id;

test("with first_value, a table that fits in the first schema is taken from that read alone: the schemas list and the other schemas are not read, and the plan says so", async (t) => {
  const { plan, run, state, inputs } = await setup(t, { search: true, first: "dbo" });
  state.tables = { dbo: ["customer"], sales: ["customer"] };
  const request = link({ match: { name: "customer" } }, tablesOnly);
  const made = await plan(request);
  assert.equal(made.searched, undefined);
  assert.deepEqual((await inputs(request)).filter((entry) => entry.binding?.kind === "searched").map((entry) => [entry.ref, entry.binding.first_value]), [[schemaRef, "dbo"]]);
  const pending = await run(request);
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.error ?? pending.questions ?? null));
  assert.equal(targetOf(pending), "Tables/dbo/customer");
  assert.deepEqual(searchOrder(state), ["dbo"]);
});

test("with first_value, a table absent there reads the first schema, then the schemas list, then every other schema once, and one fit is taken", async (t) => {
  const { run, state } = await setup(t, { search: true, first: "dbo" });
  state.schemas = ["sales", "dbo", "staging"];
  state.tables = { sales: ["customer"], dbo: ["orders"] };
  const pending = await run(link({ match: { name: "customer" } }, tablesOnly));
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.error ?? pending.questions ?? null));
  assert.equal(targetOf(pending), "Tables/sales/customer");
  assert.deepEqual(searchOrder(state), ["dbo", "schemas", "sales", "staging"]);
});

test("with first_value, a table absent there and found in two other schemas gives both as candidates", async (t) => {
  const { run, state } = await setup(t, { search: true, first: "dbo" });
  state.schemas = ["dbo", "sales", "staging"];
  state.tables = { dbo: ["orders"], sales: ["customer"], staging: ["customer"] };
  const asked = await run(link({ match: { name: "customer" } }, tablesOnly));
  assert.equal(asked.status, "needs_answer", JSON.stringify(asked.error ?? null));
  assert.equal(asked.error.code, "several_matches");
  assert.deepEqual(candidateRows(asked).map((candidate) => candidate.id), ["Tables/sales/customer", "Tables/staging/customer"]);
  assert.deepEqual(searchOrder(state), ["dbo", "schemas", "sales", "staging"]);
});

test("with first_value, a failed first read stops the run as before, and a first-page-only first read with its fit is asked about, not taken", async (t) => {
  const failing = await setup(t, { search: true, first: "dbo" });
  failing.state.tablesFail = "dbo";
  const stopped = await failing.run(link({ match: { name: "customer" } }, tablesOnly));
  failedRead(stopped);
  assert.deepEqual(searchOrder(failing.state), ["dbo"]);
  assert.deepEqual(failing.state.sent, []);
  const partial = await setup(t, { search: true, first: "dbo" });
  partial.state.tables = { dbo: ["customer"], sales: [] };
  partial.state.nextPage = "more";
  const asked = await partial.run(link({ match: { name: "customer" } }, tablesOnly));
  assert.equal(asked.status, "needs_answer", JSON.stringify(asked.error ?? null));
  assert.deepEqual(candidateRows(asked).map((candidate) => candidate.id), ["Tables/dbo/customer"]);
  firstPageAsked(asked);
  assert.deepEqual(searchOrder(partial.state), ["dbo"]);
});

test("with first_value, a first page of the first schema with no fit is asked about as an incomplete read, and no other schema is searched", async (t) => {
  const { run, state } = await setup(t, { search: true, first: "dbo" });
  state.tables = { dbo: ["orders"], sales: ["customer"] };
  state.nextPage = "more";
  const asked = await run(link({ match: { name: "customer" } }, tablesOnly));
  assert.equal(asked.status, "needs_answer", JSON.stringify(asked.error ?? null));
  firstPageAsked(asked);
  assert.equal(asked.candidates, undefined);
  assert.deepEqual(searchOrder(state), ["dbo"]);
  assert.deepEqual(state.sent, []);
});

test("with first_value, a correction after a name that fits nowhere is looked for in the first schema first, in one list or over several", async (t) => {
  for (const pin of [tablesOnly, {}]) {
    const { run, state } = await setup(t, { search: true, first: "dbo" });
    state.tables = { dbo: ["customer"], sales: ["customer"] };
    state.paths = ["Files/landing"];
    const asked = await run(link({ match: { name: "custmer" } }, pin));
    assert.equal(asked.status, "needs_answer", JSON.stringify(asked.error ?? null));
    assert.equal(asked.error.code, "no_match");
    assert.deepEqual(searchOrder(state), ["dbo", "schemas", "sales"]);
    const corrected = await run({ run_id: asked.run_id, answers: { "g1/body:target.path": { match: { name: "customer" } } } });
    assert.equal(corrected.status, "needs_confirmation", JSON.stringify([pin, corrected.error ?? corrected.questions ?? null]));
    assert.equal(targetOf(corrected), "Tables/dbo/customer");
  }
});

const tableLinks = (names) => ({ goal: { operations: ["fabric/64"] }, answers: { "g1/path_parameters:workspaceId": { value: workspace }, "g1/path_parameters:itemId": { value: lake }, "g1/body:paths": { each: names.map((name) => ({ match: { name } })) } } });

test("with first_value, several names in one answer each take their fit in the first schema before the others, and a name found only in two other schemas is asked about", async (t) => {
  const { run, state } = await setup(t, { search: true, first: "dbo" });
  state.schemas = ["dbo", "history", "sales"];
  state.tables = { dbo: ["customer"], history: ["customer", "events"], sales: ["orders", "events"] };
  const pending = await run(tableLinks(["customer", "orders"]));
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.error ?? pending.questions ?? null));
  assert.deepEqual(searchOrder(state), ["dbo", "schemas", "history", "sales"]);
  await run({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.deepEqual(state.sent, [{ paths: ["Tables/dbo/customer", "Tables/sales/orders"] }]);
  const asked = await run(tableLinks(["customer", "orders", "events"]));
  assert.equal(asked.status, "needs_answer", JSON.stringify(asked.error ?? null));
  assert.equal(asked.error.code, "several_matches");
  assert.deepEqual(candidateRows(asked).map((candidate) => candidate.id), ["Tables/history/events", "Tables/sales/events"]);
  assert.deepEqual(state.sent, [{ paths: ["Tables/dbo/customer", "Tables/sales/orders"] }]);
});

test("with first_value over several lists, a fit in the first schema is pooled with the Files list, which is read as before", async (t) => {
  const { run, state } = await setup(t, { search: true, first: "dbo" });
  state.tables = { dbo: ["customer"], sales: ["customer"] };
  state.paths = ["Files/customer"];
  const asked = await run(link({ match: { name: "customer" } }));
  assert.equal(asked.status, "needs_answer", JSON.stringify(asked.error ?? null));
  assert.deepEqual(candidateRows(asked).map((candidate) => [candidate.id, candidate.list]), [["Tables/dbo/customer", tablesLabel], ["Files/customer", filesLabel]]);
  assert.deepEqual(searchOrder(state), ["dbo"]);
  assert.equal(state.reads.filter((read) => read.includes("/files")).length, 1);
});

test("an answer at the searched input is used instead of the search: the tables list is read for that schema alone", async (t) => {
  const { plan, run, state, steps, inputs } = await setup(t, { search: true });
  state.tables = { dbo: ["customer"], sales: ["customer"] };
  const request = link({ match: { name: "customer" } }, { ...tablesOnly, [schemaRef]: { match: { name: "sales" } } });
  const made = await plan(request);
  assert.equal(made.runnable, true, JSON.stringify(made.questions));
  assert.equal((await steps(request)).some((step) => step.role === "search"), false);
  assert.equal((await inputs(request)).some((entry) => entry.binding?.kind === "searched"), false);
  assert.equal((await inputs(request)).find((entry) => entry.ref === schemaRef)?.state, "stated");
  const pending = await run(request);
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.error ?? pending.questions ?? null));
  assert.equal(targetRows(pending).find((entry) => entry.ref === "g1/body:target.path").id, "Tables/sales/customer");
  assert.deepEqual(tableReads(state), [`/v1/workspaces/${workspace}/items/${lake}/tables?schema_name=sales`]);
});

test("search-each on an input that is not an identity with a list is blocked when required and left out when optional", async (t) => {
  const { plan, runtime } = await setup(t, { search: true, schema: "invalid" });
  const request = link({ match: { name: "customer" } }, tablesOnly);
  const blocked = await plan(request);
  assert.equal(blocked.runnable, false);
  const internal = (await planOf(runtime, request)).blocked.filter((entry) => entry.ref === schemaRef);
  assert.deepEqual(internal.map((entry) => entry.reason), ["when_absent_search_each_invalid"]);
  assert.deepEqual(rowsOf(blocked.blocked).filter((entry) => entry.ref === schemaRef).map((entry) => entry.reason), internal.map((entry) => entry.detail));
  const { plan: optional, inputs } = await setup(t, { search: true, schema: "invalid", schemaRequired: false });
  const made = await optional(request);
  assert.equal(rowsOf(made.blocked).some((entry) => entry.ref === schemaRef), false, JSON.stringify(made.blocked));
  assert.equal((await inputs(request)).find((entry) => entry.ref === schemaRef)?.state, "left_out");
});

test("a search whose schemas list fails on a later page stops as an incomplete read, even beside a first-page-only tables read", async (t) => {
  const { run, state } = await setup(t, { search: true });
  state.schemasFailLater = true;
  state.nextPage = "more";
  const stopped = await run(link({ match: { name: "customer" } }, tablesOnly));
  incomplete(stopped, "page_refused");
  assert.deepEqual(state.sent, []);
});

test("a search whose tables reads are only first pages asks about the one fit, saying so, and a failed tables read stops the run", async (t) => {
  const { run, state } = await setup(t, { search: true });
  state.tables = { dbo: ["customer"], sales: [] };
  state.nextPage = "more";
  const asked = await run(link({ match: { name: "customer" } }, tablesOnly));
  assert.equal(asked.status, "needs_answer", JSON.stringify(asked.error ?? null));
  assert.deepEqual(candidateRows(asked).map((candidate) => candidate.id), ["Tables/dbo/customer"]);
  firstPageAsked(asked);
  const failing = await setup(t, { search: true });
  failing.state.tables = { dbo: ["customer"], sales: [] };
  failing.state.tablesFail = "sales";
  const stopped = await failing.run(link({ match: { name: "customer" } }, tablesOnly));
  failedRead(stopped);
  assert.equal(stopped.questions, undefined, JSON.stringify(stopped.questions));
  assert.deepEqual(failing.state.sent, []);
});

test("over several lists, a Files list that fails on a later page stops as an incomplete read beside a first-page-only tables read", async (t) => {
  const { run, state } = await setup(t);
  state.failLater = true;
  state.nextPage = "more";
  const stopped = await run(link({ match: { name: "Files/landing/Sales.csv" } }, schema));
  incomplete(stopped, "page_refused");
  assert.ok(stopped.error.message.startsWith(`${runTexts.list_incomplete[0]}${filesLabel}${runTexts.list_incomplete[1]}`), stopped.error.message);
  assert.deepEqual(state.sent, []);
});

test("over several lists, a fit in one list beside a first-page-only read of another is asked about, not taken", async (t) => {
  const { run, state } = await setup(t);
  state.nextPage = "more";
  const asked = await run(link({ match: { name: "Files/landing/Sales.csv" } }, schema));
  assert.equal(asked.status, "needs_answer", JSON.stringify(asked.error ?? null));
  const [question] = runQuestions(asked);
  assert.deepEqual(candidateRows(asked, question.ref).map((candidate) => [candidate.id, candidate.list]), [["Files/landing/Sales.csv", filesLabel]]);
  assert.equal(asked.candidates[question.ref].records_read, 3);
  assert.ok(question.ask.includes(`${tablesLabel}${runTexts.list_separator}${filesLabel}`), question.ask);
  assert.ok(question.ask.includes(runTexts.first_page_only), question.ask);
});

test("a pooled candidate's token sent back pins its own list on the replan, and the record of that list is sent", async (t) => {
  const { run, state } = await setup(t, { search: true });
  state.paths = ["Files/customer"];
  state.tables = { dbo: ["customer"], sales: [] };
  const several = await run(link({ match: { name: "customer" } }));
  assert.equal(several.status, "needs_answer", JSON.stringify(several.error ?? null));
  const file = candidateRows(several).find((candidate) => candidate.list === filesLabel);
  const reads = state.reads.length;
  const confirming = await run({ run_id: several.run_id, answers: { "g1/body:target.path": { token: file.token } } });
  assert.equal(confirming.status, "needs_confirmation", JSON.stringify(confirming.error ?? confirming.questions ?? null));
  const target = targetRows(confirming).find((entry) => entry.ref === "g1/body:target.path");
  assert.deepEqual([target.id, target.list], ["Files/customer", undefined]);
  assert.equal(state.reads.slice(reads).some((read) => read.includes("/tables")), false);
  await run({ run_id: several.run_id, confirm: confirming.confirmation.digest });
  assert.deepEqual(state.sent, [{ target: { itemId: lake, path: "Files/customer" } }]);
});

test("every answer sent again with a Files pick drops the tables list's schema, says it was not used, and sends the Files record, and a tables pin drops an answer at the Files list's own step", async (t) => {
  const { run, plan, state } = await setup(t);
  state.paths = ["Files/customer"];
  const request = link({ match: { name: "customer" } }, schema);
  const several = await run(request);
  assert.equal(several.status, "needs_answer", JSON.stringify(several.error ?? null));
  const file = candidateRows(several).find((candidate) => candidate.list === filesLabel);
  const confirming = await run({ run_id: several.run_id, answers: { ...request.answers, "g1/body:target.path": { token: file.token } } });
  assert.equal(confirming.status, "needs_confirmation", JSON.stringify(confirming.error ?? confirming.questions ?? null));
  assert.equal(confirming.unused_answers, undefined);
  const pinned = await plan(link({ match: { name: "customer" } }, { ...schema, "g1/body:target.path/list:": { branch: filesKey } }));
  assert.equal(pinned.runnable, true, JSON.stringify(pinned.questions));
  assert.deepEqual(pinned.unused_answers, Object.keys(schema));
  const filesInput = `g1/body:target.path/list:${filesKey}/query_parameters:directory`;
  const tablesPinned = await plan(link({ match: { name: "customer" } }, { ...schema, ...tablesOnly, [filesInput]: { value: "Files/raw" } }));
  assert.equal(tablesPinned.runnable, true, JSON.stringify(tablesPinned.questions));
  assert.deepEqual(tablesPinned.unused_answers, [filesInput]);
  const unknown = await refusal(plan(link({ match: { name: "customer" } }, { ...schema, "g1/body:target.path/list:": { branch: filesKey }, "g1/body:target.path/query_parameters:nothing": { value: "x" } })));
  assert.ok(refusedAs("g1/body:target.path/query_parameters:nothing", "no input in this plan has this ref")(unknown));
  await run({ run_id: several.run_id, confirm: confirming.confirmation.digest });
  assert.deepEqual(state.sent, [{ target: { itemId: lake, path: "Files/customer" } }]);
});

test("a list without match_tail takes only the whole name, not a trailing run of its segments", async (t) => {
  const { run, state } = await setup(t, { tail: false });
  state.paths = sameNames;
  const filesOnly = { "g1/body:target.path/list:": { branch: filesKey } };
  const tail = await run(link({ match: { name: "raw/sales.csv" } }, filesOnly));
  assert.equal(tail.error?.code, "no_match", JSON.stringify(tail.error ?? null));
  const whole = await run(link({ match: { name: "Files/raw/sales.csv" } }, filesOnly));
  assert.equal(whole.status, "needs_confirmation", JSON.stringify(whole.error ?? whole.questions ?? null));
});
