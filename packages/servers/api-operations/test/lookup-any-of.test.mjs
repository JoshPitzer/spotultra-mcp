import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { writeCorpusFile as write } from "./support/synthetic-corpus.mjs";
import { createApiOperationsRuntime } from "../dist/src/runtime.js";
import { operationHandlers } from "../dist/src/server/operations.js";
import { sourcesConfig } from "@spotultra/server-core";
import { settledRun } from "./support/runs.mjs";
import { inputEntries, stepEntries } from "./support/plan-groups.mjs";

const shape = sourcesConfig.shape;
const texts = JSON.parse(await readFile(new URL("../config/planning/texts.json", import.meta.url), "utf8"));
const errors = JSON.parse(await readFile(new URL("../config/planning/errors.json", import.meta.url), "utf8"));
const tenant = "11111111-2222-4333-8444-555555555555";
const workspace = "aaaaaaaa-0000-4000-8000-000000000001";
const lake = "aaaaaaaa-0000-4000-8000-000000000002";
const signal = new AbortController().signal;
const lines = ["rule"];
const rules = {
  document: shape.documents.rules, kinds: Object.fromEntries(shape.vocabularies.kind.map((kind) => [kind, "meaning"])), meanings: "meanings", encoded: "encoded",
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
const contracts = {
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
};
const member = (name, required, kind, extra = {}) => ({ member: name, required, kind, basis: "rule:test", ...extra });
const tableSource = (item) => ({
  operation: "fabric/61", collection: tables, scope: "caller", records: "response:tables[]", identity: "response:tables[].name", name: "response:tables[].name",
  match_on: ["response:tables[].name", "response:tables[].schema_name", "response:tables[].storage_location"], paging: { by: "first-page-only", next: "response:next_page_token" },
  context: [{ input: "path_parameters:workspaceId", from: "path_parameters:workspaceId" }, { input: "path_parameters:itemId", from: item }, { input: "query_parameters:schema_name", from_match: "response:tables[].schema_name", when_absent: "resolve-independently" }],
  identity_part: { member: "response:tables[].storage_location", url_path_from: 2, url_scheme: "https" },
});
const fileSource = (item) => ({
  operation: "fabric/72", collection: files, scope: "caller", records: "response:paths[]", identity: "response:paths[].name", name: "response:paths[].name",
  match_on: ["response:paths[].name", "response:paths[].lastModified"], paging: { by: "continuation", token: "header:x-ms-continuation", token_query_parameter: "continuation" },
  context: [{ input: "path_parameters:workspaceId", from: "path_parameters:workspaceId" }, { input: "query_parameters:directory", from: item, suffix: "/Files" }, { input: "query_parameters:recursive", value: true }],
  identity_part: { member: "response:paths[].name", path_from: 1 },
});
const listOf = (shown) => [{ records: shown.split("[]")[0] + "[]", scope: "caller", paging: { by: "none" }, show: [shown], conditions: [{ member: shown, compare: "value", applied: "after-reading" }] }];
const workspaceMember = member("path_parameters:workspaceId", true, "person");
const valueSources = {
  "fabric/61": { lists: [{ ...listOf("response:tables[].name")[0], paging: { by: "first-page-only", next: "response:next_page_token" } }], members: [workspaceMember, member("path_parameters:itemId", true, "person"), member("query_parameters:schema_name", true, "person")] },
  "fabric/72": {
    lists: [{ ...listOf("response:paths[].name")[0], conditions: [...listOf("response:paths[].name")[0].conditions, { member: "response:paths[].isDirectory", compare: "fixed_values", values: [false, true], applied: "after-reading" }], paging: { by: "continuation", token: "header:x-ms-continuation", token_query_parameter: "continuation" } }],
    members: [workspaceMember, member("query_parameters:directory", false, "person"), member("query_parameters:recursive", true, "fixed_values", { source: { values: [false, true] } }), member("query_parameters:continuation", false, "runtime", { source: { handled_by: "paging" } })],
  },
  "fabric/62": { members: [workspaceMember, member("body:target.itemId", true, "person"), member("body:target.path", true, "person", { lookup: { any_of: [tableSource("body:target.itemId"), fileSource("body:target.itemId")] } })] },
  "fabric/63": { members: [workspaceMember, member("body:requests[].itemId", true, "person"), member("body:requests[].path", true, "person", { lookup: { any_of: [tableSource("body:requests[].itemId"), fileSource("body:requests[].itemId")] } })] },
};

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), "any-of-corpus-"));
  const downloads = await mkdtemp(join(tmpdir(), "any-of-downloads-"));
  t.after(() => Promise.all([rm(root, { recursive: true, force: true }), rm(downloads, { recursive: true, force: true })]));
  const ids = {};
  for (const [key, document] of Object.entries(contracts)) {
    const [plane, id] = key.split("/");
    (ids[plane] ??= {})[id] = { path: "spec.json", last_updated: "2026-01-01T00:00:00Z" };
    await write(root, `${key}/operation-contract/operation-contract.json`, document);
    await write(root, `${key}/operation-contract/operation-contract-value-source.json`, { document: shape.documents.operation, plane: document.plane, spotultra_id: id, rules: "value-source-rules.json", ...valueSources[key] });
    await write(root, `${key}/operation-contract/operation-contract-value-directory.json`, { document: "operation-contract-value-directory", plane: document.plane, spotultra_id: id, members: [] });
    await write(root, `${key}/what-it-does.md`, `---\ncapability: onelake/anyof/${document.operation.toLowerCase()}\npath: ${document.path}\n---\n\n## What it does\n\n${document.operation}.\n`);
    await write(root, `${key}/search-terms.md`, `## Search terms\n\n1. ${document.operation}\n`);
  }
  await write(root, "index.json", { ids });
  await write(root, "routing-index.json", { entries: [] });
  await write(root, "value-source-rules.json", rules);
  const state = { reads: [], sent: [], nextPage: undefined, loop: false, endless: false, failLater: false };
  const json = (value, headers = {}, status = 200) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json", ...headers } });
  const runtime = await createApiOperationsRuntime({
    corpus_root: root, downloads_root: downloads, invocation: async () => ({ tenant_id: tenant, account_id: "tester" }),
    credentials: { acquire: async () => "test-token", optional: async () => [] },
    fetch: async (address, init) => {
      const url = new URL(String(address));
      if (init.method === "GET") state.reads.push(url.pathname + url.search);
      if (init.method === "GET" && url.pathname.endsWith("/tables")) {
        return json({ tables: [{ name: "customer", schema_name: "dbo", storage_location: `https://onelake.dfs.fabric.microsoft.com/${workspace}/${lake}/Tables/dbo/customer` }], ...(state.nextPage === undefined ? {} : { next_page_token: state.nextPage }) });
      }
      if (init.method === "GET" && url.pathname.endsWith("/files")) {
        const continuation = url.searchParams.get("continuation");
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
    assert.equal(view.status, "needs_confirmation", JSON.stringify(view.stop ?? view.questions ?? null));
    view = await run({ run_id: view.run_id, confirm: view.confirmation.digest });
    return state.sent;
  };
  return { state, plan, run, sent };
}

const tablesKey = "fabric/61 response:tables[]";
const filesKey = "fabric/72 response:paths[]";
const link = (path, extra = {}) => ({ goal: { operations: ["fabric/62"] }, answers: { "g1/path_parameters:workspaceId": { value: workspace }, "g1/body:target.itemId": { value: lake }, ...(path === undefined ? {} : { "g1/body:target.path": path }), ...extra } });
const refusal = async (promise) => { try { await promise; return undefined; } catch (error) { return error; } };

test("an unanswered lookup over several lists offers every list's match members", async (t) => {
  const { plan } = await setup(t);
  const asked = (await plan(link())).questions.find((entry) => entry.ref === "g1/body:target.path");
  assert.equal(asked.answer_forms.match, undefined);
  assert.deepEqual(asked.answer_forms.match_by_list, { [tablesKey]: ["name", "schema_name", "storage_location"], [filesKey]: ["name", "lastModified"] });
  assert.ok(asked.ask.startsWith(texts.any_of_lookup_ask[0] + "target.path of Links_Create" + texts.any_of_lookup_ask[1]));
});

test("a match that states a member only the tables list has reads that list once, with the stated schema, and needs no pick", async (t) => {
  const { plan, sent, state } = await setup(t);
  const request = link({ match: { name: "customer", schema_name: "dbo" } });
  const made = await plan(request);
  assert.equal(made.runnable, true, JSON.stringify(made.questions));
  assert.deepEqual(stepEntries(made).filter((step) => step.role === "lookup").map((step) => step.operation), ["fabric/61"]);
  assert.deepEqual(await sent(request), [{ target: { itemId: lake, path: "Tables/dbo/customer" } }]);
  assert.deepEqual(state.reads, [`/v1/workspaces/${workspace}/items/${lake}/tables?schema_name=dbo`]);
});

test("a match that fits several lists asks which list at the list ref, answered with branch", async (t) => {
  const { plan, sent, state } = await setup(t);
  const asked = await plan(link({ match: { name: "Files/landing/sales.csv" } }));
  const question = asked.questions.find((entry) => entry.ref === "g1/body:target.path/list:");
  assert.deepEqual([question.kind, question.answer_forms.branch.map((entry) => entry.value)], ["choice", [tablesKey, filesKey]]);
  const request = link({ match: { name: "Files/landing/sales.csv" } }, { "g1/body:target.path/list:": { branch: filesKey } });
  assert.equal((await plan(request)).runnable, true);
  assert.deepEqual(await sent(request), [{ target: { itemId: lake, path: "Files/landing/Sales.csv" } }]);
  const directory = encodeURIComponent(`${lake}/Files`);
  assert.deepEqual(state.reads, [`/v1/workspaces/${workspace}/files?directory=${directory}&recursive=true`, `/v1/workspaces/${workspace}/files?directory=${directory}&recursive=true&continuation=page-2`]);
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
  assert.ok(made.questions.some((entry) => entry.ref === "g1/body:target.path/query_parameters:schema_name"));
});

test("a pick on a first page of a lookup over several lists keeps its list when only the token is sent back", async (t) => {
  const { run, state } = await setup(t);
  state.nextPage = "more";
  const pending = await run(link({ match: { name: "customer", schema_name: "dbo" } }));
  assert.equal(pending.status, "needs_answer", JSON.stringify(pending.stop ?? null));
  const question = pending.questions[0];
  assert.deepEqual([question.ref, question.kind, question.answer_forms.value, question.answer_forms.with], ["g1/body:target.path", "person", true, undefined]);
  const token = question.facts.candidates[0].token;
  const confirming = await run({ run_id: pending.run_id, answers: { "g1/body:target.path": { token } } });
  assert.equal(confirming.status, "needs_confirmation", JSON.stringify(confirming.stop ?? confirming.questions ?? null));
});

test("elements choose their lists one by one, and an answer for the lookup's own inputs at the member covers every element", async (t) => {
  const { plan } = await setup(t);
  const request = (extra) => ({
    goal: { operations: ["fabric/63"] },
    answers: { "g1/path_parameters:workspaceId": { value: workspace }, "g1/body:requests": { each: [{ itemId: lake, path: { match: { name: "customer", storage_location: "Tables/dbo/customer" } } }, { itemId: lake, path: { match: { name: "landing" } } }, { itemId: lake, path: { match: { lastModified: "y" } } }] }, ...extra },
  });
  const asked = await plan(request({}));
  assert.deepEqual(asked.questions.map((entry) => entry.ref).sort(), ["g1/body:requests[].path/each:0/query_parameters:schema_name", "g1/body:requests[].path/each:1/list:"]);
  const made = await plan(request({ "g1/body:requests[].path/each:1/list:": { branch: filesKey }, "g1/body:requests[].path/query_parameters:schema_name": { value: "dbo" } }));
  assert.equal(made.runnable, true, JSON.stringify(made.questions));
  assert.deepEqual(stepEntries(made).filter((step) => step.role === "lookup").map((step) => [step.step, step.operation]), [["g1/body:requests[].path/each:0", "fabric/61"], ["g1/body:requests[].path/each:1", "fabric/72"], ["g1/body:requests[].path/each:2", "fabric/72"]]);
  assert.equal(inputEntries(made).find((entry) => entry.ref === "g1/body:requests[].path/each:0/query_parameters:schema_name")?.binding?.value, "dbo");
});

test("a list that hands back a continuation it already gave is read as incomplete, not followed again", async (t) => {
  const { run, state } = await setup(t);
  state.loop = true;
  const stopped = await run(link({ match: { name: "Files/landing" } }, { "g1/body:target.path/list:": { branch: filesKey } }));
  assert.equal(stopped.stop?.reason, "list_incomplete", JSON.stringify(stopped));
  assert.equal(stopped.stop.facts.stop_reason, "repeated_pagination_continuation");
  assert.equal(state.reads.length, 2);
});

test("a set over several lists is fitted by each list's own conditions, not only by its match members", async (t) => {
  const { plan } = await setup(t);
  const made = await plan(link({ set: { where: { isDirectory: false } } }));
  assert.equal(made.questions.some((entry) => entry.ref === "g1/body:target.path/list:"), false, JSON.stringify(made.questions));
  assert.deepEqual(stepEntries(made).filter((step) => step.role === "selection").map((step) => step.operation), ["fabric/72"]);
});

test("a list read stops at the page cap as incomplete", async (t) => {
  const { run, state } = await setup(t);
  state.endless = true;
  const stopped = await run(link({ match: { name: "Files/p1.csv" } }, { "g1/body:target.path/list:": { branch: filesKey } }));
  assert.equal(stopped.stop?.facts?.stop_reason, "max_pages", JSON.stringify(stopped.stop));
  assert.equal(state.reads.length, 1000);
});

test("a later page that fails ends the read as incomplete, keeping the pages read", async (t) => {
  const { run, state } = await setup(t);
  state.failLater = true;
  const stopped = await run(link({ match: { name: "Files/landing" } }, { "g1/body:target.path/list:": { branch: filesKey } }));
  assert.equal(stopped.stop?.reason, "list_incomplete", JSON.stringify(stopped.stop));
  assert.deepEqual([stopped.stop.facts.stop_reason, stopped.stop.facts.pages_read], ["page_refused", 1]);
});
