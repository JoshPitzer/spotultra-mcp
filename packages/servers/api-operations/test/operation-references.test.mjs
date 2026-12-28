import { copyServiceDiagnostics } from "../../../../test/support/diagnostics-fixture.mjs";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { loadOperationCorpus } from "@spotultra/server-core";
import { rulesDocument as rules } from "./fixtures/rules.mjs";
import { offlineRuntime } from "./support/offline-runtime.mjs";
import { writeFixtureOperation, writeCorpusFile as write } from "./support/synthetic-corpus.mjs";
import { createApiOperationsServer } from "../dist/src/server/index.js";
import { operationHandlers } from "../dist/src/server/operations.js";
import { runsConfig } from "../dist/src/runs/config.js";
import { corpusRuntime, json, sharedRuntime, signal } from "./support/corpus.mjs";
import { withNote } from "./support/runtime.mjs";
import { guid } from "./support/generate.mjs";
import { settledRun } from "./support/runs.mjs";

const context = { tenant_id: "11111111-2222-4333-8444-555555555555", account_id: "tester" };
const operations = {
  "80": { name: "Things_Get", method: "GET", path: "/v1/things/{thingId}" },
  "81": { name: "Things_Delete", method: "DELETE", path: "/v1/things/{thingId}" },
  "82": { name: "Parts_ListRed", method: "GET", path: "/v1/parts" },
  "83": { name: "Parts_ListBlue", method: "GET", path: "/v1/parts" },
  "84": { name: "Things_GetOld", method: "GET", path: "/v1/old/{thingId}", retired: { removed_on: "2026-10-01", evidence: "Removed.", replaced_by: [{ operation: "fabric/80" }] } },
  "85": { name: "Lists_GetPreview", method: "GET", path: "/v1/lists", deprecated: { retires_on: null, evidence: "Superseded.", replaced_by: [{ operation: "fabric/86" }] } },
  "86": { name: "Lists_Get", method: "GET", path: "/v1/lists" },
  "87": { name: "Sessions_List", method: "GET", path: "/v1/sessions", selector: { flag: "beta", value: null }, note: "Permanent: save it first with fabric/86." },
  "88": { name: "Sessions_ListBeta", method: "GET", path: "/v1/sessions", selector: { flag: "beta", value: "true" } },
  "89": { name: "Files_Read", method: "GET", path: "/v1/files", selector: { conditions: [{ location: "query", name: "comp", operator: "absent" }, { location: "query", name: "kind", operator: "absent" }] } },
  "90": { name: "Files_ReadMetadata", method: "GET", path: "/v1/files", selector: { conditions: [{ location: "query", name: "comp", operator: "equals", value: "metadata" }, { location: "query", name: "kind", operator: "absent" }] } },
  "91": { name: "Files_ReadKind", method: "GET", path: "/v1/files", selector: { conditions: [{ location: "query", name: "comp", operator: "absent" }, { location: "query", name: "kind", operator: "present" }] } },
};

async function corpus(t) {
  const root = await mkdtemp(join(tmpdir(), "references-corpus-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const inventory = Object.entries(operations).map(([id, { retired, deprecated }]) => [id, { path: "spec.json", last_updated: "2026-01-01T00:00:00Z", ...(retired && { retired }), ...(deprecated && { deprecated }) }]);
  await write(root, "index.json", { ids: { fabric: Object.fromEntries(inventory) } });
  for (const [id, { name, method, path, selector, note }] of Object.entries(operations)) {
    const members = [...path.matchAll(/\{(\w+)\}/gu)].map(([, member]) => ({ name: member, type: "string", required: true }));
    await writeFixtureOperation(root, `fabric/${id}`, {
      plane: "Fabric", spotultra_id: id, operation: name, method, path, host: "api.fabric.microsoft.com", execution_identity: "delegated", ...(selector && { selector }),
      ...(members.length === 0 ? {} : { path_parameters: { members } }),
    });
    await write(root, `fabric/${id}/what-it-does.md`, `---\ncapability: things/thing/act\npath: ${path}\n${note === undefined ? "" : `note: ${note}\n`}---\n\n## What it does\n\n${name}.\n`);
  }
  await copyServiceDiagnostics(root);
  await write(root, "planning/value-source-rules.json", rules());
  await write(root, "enum/1/enum.json", { id: 1, type: "string", closed: true, values: ["a"] });
  return root;
}

const realCorpus = process.env.SPOTULTRA_TEST_CORPUS_ROOT ?? fileURLToPath(new URL("../../../../../spotultra-corpus/", import.meta.url));

async function connected(t, root) {
  const runtime = await offlineRuntime(t, context, root);
  const server = createApiOperationsServer(runtime);
  const client = new Client({ name: "references", version: "0.0.0" });
  t.after(() => Promise.allSettled([client.close(), server.close()]));
  const [near, far] = InMemoryTransport.createLinkedPair();
  await server.connect(far);
  await client.connect(near);
  const call = async (name, request) => JSON.parse((await client.callTool({ name, arguments: request })).content[0].text);
  return { catalog: runtime.catalog, call };
}

test("a method and path give the one current operation, however its parameters and letters are written", async (t) => {
  const { catalog } = await connected(t, await corpus(t));
  for (const reference of ["GET /v1/things/{}", "get /V1/Things/{anyName}", "fabric/80"]) assert.equal(catalog.resolve(reference), "fabric/80");
  assert.equal(catalog.resolve("DELETE /v1/things/{}"), "fabric/81");
  assert.equal(catalog.resolve("GET /v1/lists"), "fabric/86");
});

test("a path that several operations share gives the one that needs no flag or other condition", async (t) => {
  const { catalog } = await connected(t, await corpus(t));
  assert.equal(catalog.resolve("GET /v1/sessions"), "fabric/87");
  assert.equal(catalog.resolve("GET /v1/files"), "fabric/89");
});

test("the note of an operation is in the search by path and in its form, and an operation without one shows none", async (t) => {
  const { call } = await connected(t, await corpus(t));
  const found = await call("operation_search", { path: "/v1/sessions" });
  assert.deepEqual(found.items.map((item) => item.note), [operations["87"].note, undefined]);
  const api = await sharedRuntime();
  const { note } = operations["87"];
  assert.equal((await operationHandlers.operation_form(withNote(api, note), { id: "fabric/343" })).note, note);
  assert.equal(Object.hasOwn(await operationHandlers.operation_form(api, { id: "fabric/343" }), "note"), false);
});

test("a failed call shows the note of its operation, whether the request was refused or the work it started failed, and a successful one does not", async (t) => {
  const { note } = operations["87"];
  const ids = { "path:workspaceId": guid(1), "path:notebookId": guid(2), "query:beta": false };
  const status = { value: "Failed" };
  const answer = async (_url, init) => init.method === "POST"
    ? status.value === undefined ? json({ errorCode: "Refused", message: "No." }, 400) : new Response(null, { status: 202, headers: { location: `https://api.fabric.microsoft.com/v1/workspaces/${guid(1)}/items/${guid(2)}/jobs/instances/${guid(3)}`, "retry-after": "0" } })
    : json({ id: guid(3), itemId: guid(2), jobType: "RunNotebook", invokeType: "Manual", status: status.value, rootActivityId: guid(4), startTimeUtc: "2027-01-01T00:00:00", endTimeUtc: "2027-01-01T00:01:00", failureReason: null });
  const api = await corpusRuntime(t, answer, { sleep: async () => {} });
  const noted = withNote(api, note);
  const call = (runtime) => operationHandlers.operation_call(runtime, { id: "fabric/515", input: ids }, signal);
  const failed = await call(noted);
  assert.deepEqual([failed.outcome, failed.note], ["failed", note], JSON.stringify(failed));
  assert.equal(Object.hasOwn(await call(withNote(api)), "note"), false);
  status.value = "Completed";
  const done = await call(noted);
  assert.deepEqual([done.outcome, Object.hasOwn(done, "note")], ["completed", false], JSON.stringify(done));
  status.value = undefined;
  const refused = await call(noted);
  assert.deepEqual([typeof refused.error.code, refused.note], ["string", note]);
});

test("every note of the corpus is in the search by path, the form and the plan of its operation", async (t) => {
  const api = await sharedRuntime();
  const noted = api.catalog.list().filter((entry) => entry.note !== undefined && entry.retired === undefined);
  for (const { id, path, note } of noted) {
    const { items } = await operationHandlers.operation_search(api, { path });
    assert.equal(items.find((item) => item.id === id)?.note, note, id);
    assert.equal((await operationHandlers.operation_form(api, { id })).note, note, id);
    assert.deepEqual((await operationHandlers.operation_plan(api, { goal: { operations: [id] }, answers: {} })).notes, [`g1: ${note}`], id);
  }
  t.diagnostic(`${noted.length} notes`);
});

test("a method and path that give no single current operation are refused with what to use", async (t) => {
  const { catalog } = await connected(t, await corpus(t));
  for (const reference of ["PUT /v1/things/{}", "GET /v1/things", "GET /v1/things/{}/more", "GET /v1/things/abc"]) {
    assert.throws(() => catalog.resolve(reference), (error) => error.code === "operation_not_found" && error.message.includes(reference));
  }
  assert.throws(() => catalog.resolve("GET /v1/parts"), (error) => {
    assert.equal(error.code, "operation_ambiguous");
    assert.deepEqual(error.details.operations.map(({ id, operation }) => [id, operation]), [["fabric/82", "Parts_ListRed"], ["fabric/83", "Parts_ListBlue"]]);
    return true;
  });
  assert.throws(() => catalog.resolve("GET /v1/old/{}"), (error) => {
    assert.equal(error.code, "operation_not_current");
    assert.match(error.details.operations[0].says, /Use fabric\/80/u);
    return true;
  });
});

test("the server answers a method and path exactly as it answers the ID", async (t) => {
  const { call } = await connected(t, realCorpus);
  const byId = "fabric/567";
  const byPath = "GET /v1/workspaces/{}/reports";
  for (const tool of ["operation_form", "operation_describe"]) {
    const expected = await call(tool, { id: byId });
    const actual = await call(tool, { id: byPath });
    for (const reply of [expected, actual]) for (const timed of [reply, reply.form]) delete timed?.execution_metrics;
    assert.equal(expected.error, undefined, JSON.stringify(expected));
    assert.deepEqual(actual, expected);
  }
  for (const tool of ["operation_plan", "operation_run"]) {
    const expected = await call(tool, { goal: { operations: [byId] } });
    assert.ok(JSON.stringify(expected).includes("g1/"), JSON.stringify(expected));
    assert.deepEqual(await call(tool, { goal: { operations: [byPath] } }), expected);
  }
  const refused = await call("operation_call", { id: "DELETE /v1/workspaces/{}/reports", input: {} });
  assert.equal(refused.error.code, "operation_not_found");
  const ambiguous = await call("operation_run", { goal: { operations: [byPath, "DELETE /v1/workspaces/{}/playbooks/{}/sections/{}"] } });
  assert.equal(ambiguous.error.code, "operation_ambiguous");
  assert.ok(ambiguous.error.operations.length > 1);
});

test("every current operation of the corpus is reached by its method and path, or listed among those that share them", async () => {
  const { catalog } = await loadOperationCorpus({ corpus_root: realCorpus });
  const current = catalog.list().filter((entry) => entry.retired === undefined && entry.deprecated === undefined);
  assert.ok(current.length > 0);
  const choice = ({ id, operation, summary: description, selector }) => ({ id, operation, description, ...(selector && { selector }) });
  const sendsNothing = (selector) => selector?.value === null || selector?.conditions?.every(({ operator }) => operator === "absent") === true;
  let selectors = 0;
  for (const entry of current) {
    const { id, method, path } = entry;
    const plain = current.filter((other) => other.method === method && other.path === path && sendsNothing(other.selector));
    let reached;
    try { reached = [catalog.resolve(`${method} ${path}`)]; } catch (error) {
      const listed = error.details?.operations ?? [];
      assert.deepEqual(listed.find((offered) => offered.id === id), choice(entry));
      reached = listed.map((offered) => offered.id);
      selectors += entry.selector === undefined ? 0 : 1;
    }
    assert.deepEqual(plain.length === 1 ? reached : reached.filter((other) => other === id), [plain.length === 1 ? plain[0].id : id], `${id} ${method} ${path}`);
  }
  assert.ok(selectors > 0);
});

test("a refused write says that part of its target can have changed, in a call and in a run, by the same sentence", async (t) => {
  const says = runsConfig.texts.refused_write;
  assert.match(says, /can still have changed part of its target: read the current state/u);
  const listed = { workspaces: { id: guid(1), displayName: "Sales", type: "Workspace" }, notebooks: { id: guid(2), displayName: "Load", type: "Notebook", workspaceId: guid(1) } };
  const reads = { status: 200 };
  const api = await corpusRuntime(t, async (url, init) => init.method === "GET" && reads.status === 200 ? json({ value: [listed[new URL(url).pathname.split("/").at(-1)] ?? listed.notebooks] }) : json({ errorCode: "Refused", message: "No." }, 400), { sleep: async () => {} });
  const reply = await operationHandlers.operation_call(api, { id: "fabric/515", input: { "path:workspaceId": guid(1), "path:notebookId": guid(2), "query:beta": false } }, signal);
  assert.ok(reply.error.message.endsWith(` ${says}`), reply.error.message);
  const place = { "g1/path_parameters:workspaceId": { value: guid(1) } };
  const pending = await settledRun(api, { goal: { operations: ["fabric/515"] }, answers: { ...place, "g1/path_parameters:notebookId": { value: guid(2) }, "g1/query_parameters:beta": { value: false } } }, signal);
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.error ?? pending.questions));
  const failed = await settledRun(api, { run_id: pending.run_id, confirm: pending.confirmation.digest }, signal);
  assert.deepEqual([failed.status, failed.outcome.notes], ["failed", [says]], JSON.stringify(failed));
  reads.status = 400;
  const read = await settledRun(api, { goal: { operations: ["fabric/410"] }, answers: place }, signal).then((value) => value, (error) => error);
  assert.equal(JSON.stringify(read).includes(says), false);
});
