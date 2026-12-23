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

const context = { tenant_id: "11111111-2222-4333-8444-555555555555", account_id: "tester" };
const operations = {
  "80": { name: "Things_Get", method: "GET", path: "/v1/things/{thingId}" },
  "81": { name: "Things_Delete", method: "DELETE", path: "/v1/things/{thingId}" },
  "82": { name: "Parts_ListRed", method: "GET", path: "/v1/parts" },
  "83": { name: "Parts_ListBlue", method: "GET", path: "/v1/parts" },
  "84": { name: "Things_GetOld", method: "GET", path: "/v1/old/{thingId}", retired: { removed_on: "2026-10-01", evidence: "Removed.", replaced_by: [{ operation: "fabric/80" }] } },
  "85": { name: "Lists_GetPreview", method: "GET", path: "/v1/lists", deprecated: { retires_on: null, evidence: "Superseded.", replaced_by: [{ operation: "fabric/86" }] } },
  "86": { name: "Lists_Get", method: "GET", path: "/v1/lists" },
};

async function corpus(t) {
  const root = await mkdtemp(join(tmpdir(), "references-corpus-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const inventory = Object.entries(operations).map(([id, { retired, deprecated }]) => [id, { path: "spec.json", last_updated: "2026-01-01T00:00:00Z", ...(retired && { retired }), ...(deprecated && { deprecated }) }]);
  await write(root, "index.json", { ids: { fabric: Object.fromEntries(inventory) } });
  for (const [id, { name, method, path }] of Object.entries(operations)) {
    const members = [...path.matchAll(/\{(\w+)\}/gu)].map(([, member]) => ({ name: member, type: "string", required: true }));
    await writeFixtureOperation(root, `fabric/${id}`, {
      plane: "Fabric", spotultra_id: id, operation: name, method, path, host: "api.fabric.microsoft.com", execution_identity: "delegated",
      ...(members.length === 0 ? {} : { path_parameters: { members } }),
    });
    await write(root, `fabric/${id}/what-it-does.md`, `---\ncapability: things/thing/act\npath: ${path}\n---\n\n## What it does\n\n${name}.\n`);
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
  const ambiguous = await call("operation_run", { goal: { operations: [byPath, "GET /v1/workspaces/{}/spark/livySessions"] } });
  assert.equal(ambiguous.error.code, "operation_ambiguous");
  assert.equal(ambiguous.error.operations.length, 2);
});

test("every current operation of the corpus is reached by its method and path, or listed among those that share them", async () => {
  const { catalog } = await loadOperationCorpus({ corpus_root: realCorpus });
  const current = catalog.list().filter((entry) => entry.retired === undefined && entry.deprecated === undefined);
  assert.ok(current.length > 0);
  const choice = ({ id, operation, summary: description, selector }) => ({ id, operation, description, ...(selector && { selector }) });
  let selectors = 0;
  for (const entry of current) {
    const { id, method, path } = entry;
    let reached;
    try { reached = [catalog.resolve(`${method} ${path}`)]; } catch (error) {
      const listed = error.details?.operations ?? [];
      assert.deepEqual(listed.find((offered) => offered.id === id), choice(entry));
      reached = listed.map((offered) => offered.id);
      selectors += entry.selector === undefined ? 0 : 1;
    }
    assert.ok(reached.includes(id), `${id} ${method} ${path}`);
  }
  assert.ok(selectors > 0);
});
