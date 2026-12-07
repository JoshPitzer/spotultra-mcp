import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { createApiOperationsRuntime, inspectCorpus } from "../dist/src/index.js";
import { createAcceptedReads } from "../dist/src/composition/accepted.js";
import { operationHandlers } from "../dist/src/server/operations.js";
import { sourcesConfig } from "@spotultra/server-core";

const shape = sourcesConfig.shape;
const context = { tenant_id: "11111111-2222-4333-8444-555555555555", account_id: "tester" };
const signal = new AbortController().signal;
const names = { "70": "Things_List", "71": "Things_ListOld", "72": "Things_ListWithdrawing" };
const notices = {
  "71": { retires_on: "2027-03-31", evidence: "Microsoft announced its retirement.", replaced_by: [{ operation: "fabric/70" }] },
  "72": { retires_on: null, evidence: "Microsoft will withdraw the feature.", no_replacement: { reason: "The feature is being withdrawn." } },
};

function rules() {
  const lines = ["rule"];
  return {
    document: shape.documents.rules, kinds: Object.fromEntries(shape.vocabularies.kind.map((kind) => [kind, "meaning"])), meanings: "meanings", encoded: "encoded",
    choices: lines, reading_a_list: lines, context: lines, scope: lines, matching: lines, sets: lines, hand_over: lines, content: lines, same_record: lines, person: lines, basis: "basis",
  };
}

async function write(root, path, content) {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), typeof content === "string" ? content : JSON.stringify(content));
}

async function corpus(t, { deprecated = notices, retired = {}, path = (id) => `/v1/things/${id}` } = {}) {
  const root = await mkdtemp(join(tmpdir(), "deprecated-corpus-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const marked = (id) => ({ ...(deprecated[id] === undefined ? {} : { deprecated: deprecated[id] }), ...(retired[id] === undefined ? {} : { retired: retired[id] }) });
  await write(root, "index.json", { ids: { fabric: Object.fromEntries(Object.keys(names).map((id) => [id, { path: "spec.json", last_updated: "2026-01-01T00:00:00Z", ...marked(id) }])) } });
  for (const [id, name] of Object.entries(names)) {
    await write(root, `fabric/${id}/operation-contract/operation-contract.json`, {
      document: "operation-contract", plane: "Fabric", spotultra_id: id, operation: name, method: "GET", path: path(id), host: "api.fabric.microsoft.com", execution_identity: "either",
      response: { variants: [{ status: 200, lifecycle: { kind: "terminal" }, root: { type: "object" }, members: [{ name: "id", type: "string", always_present: true }] }] },
    });
    await write(root, `fabric/${id}/operation-contract/operation-contract-value-directory.json`, { document: "operation-contract-value-directory", plane: "Fabric", spotultra_id: id, members: [] });
    await write(root, `fabric/${id}/what-it-does.md`, `---\ncapability: things/thing/list\npath: ${path(id)}\n---\n\n## What it does\n\nLists things (${name}).${id === "71" ? " Uses the legacy archive vault." : ""}\n`);
    await write(root, `fabric/${id}/search-terms.md`, `## Search terms\n\n1. list things\n2. ${name}\n`);
  }
  await write(root, "routing-index.json", { entries: [] });
  await write(root, "value-source-rules.json", rules());
  await write(root, "enum/1/enum.json", { id: 1, type: "string", closed: true, values: ["a"] });
  return root;
}

async function runtimeFor(t, root) {
  const downloads = await mkdtemp(join(tmpdir(), "deprecated-downloads-"));
  t.after(() => rm(downloads, { recursive: true, force: true }));
  const runtime = await createApiOperationsRuntime({ corpus_root: root, downloads_root: downloads, invocation: async () => context, credentials: { acquire: async () => "test-token" }, fetch: async () => new Response(JSON.stringify({ id: "t-1" }), { status: 200, headers: { "content-type": "application/json" } }) });
  t.after(() => runtime.close());
  return runtime;
}

test("search leaves deprecated operations out of items and lists them apart with their replacements, and the hierarchy counts them apart", async (t) => {
  const runtime = await runtimeFor(t, await corpus(t));
  const found = await operationHandlers.operation_search(runtime, { query: "list things" }, signal);
  assert.deepEqual(found.items.map((item) => item.id), ["fabric/70"]);
  assert.equal(found.total, 1);
  assert.deepEqual(found.deprecated_matches.operations.map((item) => item.id).sort(), ["fabric/71", "fabric/72"]);
  const old = found.deprecated_matches.operations.find((item) => item.id === "fabric/71").deprecated;
  assert.equal(old.retires_on, "2027-03-31");
  assert.deepEqual(old.replaced_by, [{ id: "fabric/70", operation: "Things_List", description: "Lists things (Things_List)." }]);
  assert.equal(old.message, "fabric/71 (Things_ListOld) is deprecated by Microsoft and retires on 2027-03-31. Use fabric/70 (Things_List) instead.");
  const withdrawing = found.deprecated_matches.operations.find((item) => item.id === "fabric/72").deprecated;
  assert.equal(withdrawing.retires_on, null);
  assert.match(withdrawing.message, /fabric\/72 \(Things_ListWithdrawing\) is deprecated by Microsoft\. Nothing replaces it: The feature is being withdrawn\./u);
  assert.equal(typeof found.deprecated_matches.says, "string");
  const byPath = await operationHandlers.operation_search(runtime, { method: "GET", path: "/v1/things/71" }, signal);
  assert.deepEqual(byPath.items, []);
  assert.deepEqual(byPath.deprecated_matches.operations.map((item) => item.id), ["fabric/71"]);
  const tree = await operationHandlers.operation_hierarchy(runtime, {}, signal);
  assert.equal(tree.operation_count, 1);
  assert.equal(tree.deprecated_count, 2);
  const plain = await runtimeFor(t, await corpus(t, { deprecated: {} }));
  assert.equal(Object.hasOwn(await operationHandlers.operation_search(plain, { query: "list things" }, signal), "deprecated_matches"), false);
});

test("a deprecated operation that holds every word does not hide live operations that hold only some of them", async (t) => {
  const runtime = await runtimeFor(t, await corpus(t));
  const found = await operationHandlers.operation_search(runtime, { query: "things legacy archive vault" }, signal);
  assert.deepEqual(found.items.map((item) => item.id), ["fabric/70"]);
  assert.ok(found.deprecated_matches.operations.some((item) => item.id === "fabric/71"));
});

test("a deprecated operation named explicitly is described, composed and called, each with its deprecated notice", async (t) => {
  const runtime = await runtimeFor(t, await corpus(t));
  const described = await operationHandlers.operation_describe(runtime, { id: "fabric/71" }, signal);
  assert.equal(described.deprecated.retires_on, "2027-03-31");
  assert.equal(described.deprecated.evidence, "Microsoft announced its retirement.");
  assert.equal(described.contract.operation, "Things_ListOld");
  assert.equal(typeof described.operation_sha256, "string");
  assert.ok(Array.isArray(described.form.slots));
  const pinned = { id: "fabric/71", operation_sha256: described.operation_sha256, input: {} };
  const composed = await operationHandlers.operation_compose(runtime, pinned, signal);
  assert.equal(composed.error, undefined, JSON.stringify(composed));
  assert.deepEqual(composed.deprecated, described.deprecated);
  const called = await operationHandlers.operation_call(runtime, pinned, signal);
  assert.equal(called.error, undefined, JSON.stringify(called));
  assert.deepEqual(called.response.data, { id: "t-1" });
  assert.deepEqual(called.deprecated, described.deprecated);
  const sent = await operationHandlers.operation_send(runtime, { digest: composed.digest }, signal);
  assert.deepEqual(sent.deprecated, described.deprecated);
  const live = await operationHandlers.operation_describe(runtime, { id: "fabric/70" }, signal);
  assert.equal(Object.hasOwn(live, "deprecated"), false);
  const liveCall = await operationHandlers.operation_call(runtime, { id: "fabric/70", operation_sha256: live.operation_sha256, input: {} }, signal);
  assert.equal(Object.hasOwn(liveCall, "deprecated"), false);
});

test("a location is followed with a live read when one has its path, and with a deprecated read only when none does", async (t) => {
  const shared = await runtimeFor(t, await corpus(t, { path: () => "/v1/things" }));
  const reads = createAcceptedReads(shared.catalog, shared.planning.operation);
  assert.equal(reads.readAt("https://api.fabric.microsoft.com/v1/things").operation.id, "fabric/70");
  const own = await runtimeFor(t, await corpus(t));
  assert.equal(createAcceptedReads(own.catalog, own.planning.operation).readAt("https://api.fabric.microsoft.com/v1/things/71").operation.id, "fabric/71");
});

test("a deprecation record that is malformed, points at an unusable replacement, or sits beside a retirement refuses the corpus", async (t) => {
  const cases = {
    unknown: { deprecated: { ...notices, "71": { ...notices["71"], replaced_by: [{ operation: "fabric/999" }] } } },
    deprecated_replacement: { deprecated: { ...notices, "71": { ...notices["71"], replaced_by: [{ operation: "fabric/72" }] } } },
    retired_replacement: { deprecated: notices, retired: { "70": { removed_on: null, evidence: "Gone.", no_replacement: { reason: "x" } } } },
    self: { deprecated: { ...notices, "71": { ...notices["71"], replaced_by: [{ operation: "fabric/71" }] } } },
    both_kinds: { deprecated: notices, retired: { "71": { removed_on: null, evidence: "Gone.", replaced_by: [{ operation: "fabric/70" }] } } },
    both_outcomes: { deprecated: { ...notices, "71": { ...notices["71"], no_replacement: { reason: "x" } } } },
    removed_on: { deprecated: { ...notices, "71": { removed_on: "2027-03-31", evidence: "x", replaced_by: [{ operation: "fabric/70" }] } } },
    date: { deprecated: { ...notices, "71": { ...notices["71"], retires_on: "March 2027" } } },
    evidence: { deprecated: { ...notices, "71": { ...notices["71"], evidence: " " } } },
    extra: { deprecated: { ...notices, "71": { ...notices["71"], note: "x" } } },
  };
  for (const [name, marks] of Object.entries(cases)) {
    const inspection = await inspectCorpus(await corpus(t, marks));
    assert.equal(inspection.valid, false, name);
    assert.match(inspection.problem, /record of fabric\/7[01]/u, name);
  }
  assert.equal((await inspectCorpus(await corpus(t))).valid, true);
});
