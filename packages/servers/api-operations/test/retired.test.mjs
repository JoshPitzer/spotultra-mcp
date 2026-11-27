import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { corpusChange, corpusRevision, createApiOperationsRuntime, inspectCorpus } from "../dist/src/index.js";
import { operationHandlers } from "../dist/src/server/operations.js";
import { gapLayerView, kinLayerView, sourcesConfig, valueSourceLayerView } from "@spotultra/server-core";

const shape = sourcesConfig.shape;
const context = { tenant_id: "11111111-2222-4333-8444-555555555555", account_id: "tester" };

const live = { "58": "Workspaces_List", "59": "Workspaces_ListAll" };
const retirements = {
  "60": { removed_on: "2026-10-01", evidence: "Removed from the Fabric REST specification.", replaced_by: [{ operation: "fabric/58" }] },
  "61": { removed_on: null, evidence: "Split in two.", replaced_by: [{ operation: "fabric/58", when: "For the caller's own workspaces." }, { operation: "fabric/59", when: "For every workspace in the tenant." }] },
  "62": { removed_on: "2026-09-15", evidence: "Withdrawn.", no_replacement: { reason: "Microsoft withdrew the feature." } },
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

async function corpus(t, { retired = retirements } = {}) {
  const root = await mkdtemp(join(tmpdir(), "retired-corpus-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const names = { ...live, "60": "Workspaces_ListOld", "61": "Workspaces_ListLegacy", "62": "Workspaces_Withdrawn" };
  const ids = Object.fromEntries(Object.keys(names).map((id) => [id, { path: "spec.json", last_updated: "2026-01-01T00:00:00Z", ...(retired[id] === undefined ? {} : { retired: retired[id] }) }]));
  await write(root, "index.json", { ids: { fabric: ids } });
  for (const [id, name] of Object.entries(names)) {
    await write(root, `fabric/${id}/operation-contract/operation-contract.json`, { plane: "Fabric", operation: name, method: "GET", path: `/v1/workspaces/${id}`, host: "api.fabric.microsoft.com", execution_identity: "delegated" });
    const statement = retired[id] === undefined ? `Lists workspaces (${name}).` : `Retired by Microsoft; use the replacement named in the catalog.`;
    await write(root, `fabric/${id}/what-it-does.md`, `---\ncapability: workspaces/workspace/list\npath: /v1/workspaces/${id}\n---\n\n## What it does\n\n${statement}\n`);
    await write(root, `fabric/${id}/search-terms.md`, `## Search terms\n\n1. list workspaces\n2. ${name}\n`);
  }
  await write(root, "routing-index.json", { entries: [] });
  await write(root, "value-source-rules.json", rules());
  await write(root, "enum/1/enum.json", { id: 1, type: "string", closed: true, values: ["a"] });
  return root;
}

async function runtimeFor(t, root) {
  const runtime = await createApiOperationsRuntime({ corpus_root: root, invocation: async () => context, credentials: { acquire: async () => "test-token" }, fetch: async () => { throw new Error("no network in this test"); } });
  t.after(() => runtime.close());
  return runtime;
}

const signal = new AbortController().signal;

test("search and describe return a retired operation as retired, with its replacements, after the live operations", async (t) => {
  const runtime = await runtimeFor(t, await corpus(t));
  const found = await operationHandlers.operation_search(runtime, { query: "list workspaces" }, signal);
  assert.deepEqual(found.items.map((item) => item.id), ["fabric/58", "fabric/59", "fabric/60", "fabric/61", "fabric/62"]);
  assert.equal(found.items[0].retired, undefined);
  const sixty = found.items[2].retired;
  assert.equal(sixty.removed_on, "2026-10-01");
  assert.deepEqual(sixty.replaced_by, [{ id: "fabric/58", operation: "Workspaces_List", description: "Lists workspaces (Workspaces_List)." }]);
  assert.equal(sixty.message, "fabric/60 (Workspaces_ListOld) was retired by Microsoft on 2026-10-01. Use fabric/58 (Workspaces_List) instead.");
  const sixtyOne = found.items[3].retired;
  assert.deepEqual(sixtyOne.replaced_by.map((item) => [item.id, item.when]), [["fabric/58", "For the caller's own workspaces."], ["fabric/59", "For every workspace in the tenant."]]);
  assert.match(sixtyOne.message, /was retired by Microsoft\. Use fabric\/58 \(Workspaces_List\) or fabric\/59 \(Workspaces_ListAll\) instead\. Its replaced_by list says when/u);
  assert.equal(found.items[4].retired.no_replacement.reason, "Microsoft withdrew the feature.");
  assert.match(found.items[4].retired.message, /Nothing replaces it: Microsoft withdrew the feature\./u);
  const described = await operationHandlers.operation_describe(runtime, { id: "fabric/60" }, signal);
  assert.equal(described.retired.message, sixty.message);
  assert.equal(described.form, undefined);
  assert.equal(described.contract, undefined);
  assert.equal(described.operation_sha256, undefined);
  const byPath = await operationHandlers.operation_search(runtime, { method: "GET", path: "/v1/workspaces/60" }, signal);
  assert.deepEqual(byPath.items.map((item) => item.id), ["fabric/60"]);
  const tree = await operationHandlers.operation_hierarchy(runtime, {}, signal);
  assert.equal(tree.operation_count, 2);
  assert.equal(tree.retired_count, 3);
});

test("form, compose, send, call, plan and the executor refuse a retired operation and name its replacement", async (t) => {
  const runtime = await runtimeFor(t, await corpus(t));
  const refused = (error) => error.code === "operation_retired" && error.message.includes("fabric/58 (Workspaces_List)") && error.details?.retired?.replaced_by?.[0]?.id === "fabric/58";
  for (const name of ["operation_form", "operation_compose", "operation_send", "operation_call"]) {
    await assert.rejects(Promise.resolve().then(() => operationHandlers[name](runtime, { id: "fabric/60", operation_sha256: "x".repeat(64), input: {} }, signal)), refused, name);
  }
  await assert.rejects(operationHandlers.operation_plan(runtime, { goal: { operations: ["fabric/60"], need: { said: "list my workspaces" } } }, signal), (error) => error.code === "operation_retired" && error.message.includes("fabric/58"));
  const backstop = await runtime.executor.form({ plane: "fabric", id: "60" });
  assert.equal(backstop.outcome, "refused");
});

test("value sources are not loaded for retired operations", async (t) => {
  const runtime = await runtimeFor(t, await corpus(t));
  const failed = runtime.sources.failures.map((failure) => failure.id).sort();
  assert.deepEqual(failed, ["fabric/58", "fabric/59"]);
  const inspection = await inspectCorpus(await corpus(t));
  assert.equal(inspection.valid, true);
  assert.equal(inspection.operations, 5);
});

test("inspection reports the same layers as startup and keeps a readable catalog usable when an auxiliary layer fails", async (t) => {
  const root = await corpus(t);
  for (const document of [undefined, sourcesConfig.layout.kin_file, sourcesConfig.layout.gaps_file, sourcesConfig.layout.rules_file]) {
    if (document !== undefined) await write(root, document, {});
    const runtime = await runtimeFor(t, root);
    const inspection = await inspectCorpus(root);
    assert.equal(inspection.operations_usable, true);
    assert.equal(inspection.valid, document === undefined);
    assert.equal(inspection.operations, runtime.catalog.list().length);
    assert.deepEqual(inspection.value_sources, valueSourceLayerView(runtime.sources));
    assert.deepEqual(inspection.in_kind, kinLayerView(runtime.planning.kin));
    assert.deepEqual(inspection.capability_gaps, gapLayerView(runtime.gaps));
  }
  const absent = join(root, "missing");
  assert.equal((await inspectCorpus(absent)).operations_usable, false);
  await assert.rejects(runtimeFor(t, absent));
});

test("a retirement record that is malformed or points at a missing or retired replacement refuses the corpus", async (t) => {
  const cases = {
    unknown: { ...retirements, "60": { ...retirements["60"], replaced_by: [{ operation: "fabric/999" }] } },
    retired: { ...retirements, "60": { ...retirements["60"], replaced_by: [{ operation: "fabric/62" }] } },
    self: { ...retirements, "60": { ...retirements["60"], replaced_by: [{ operation: "fabric/60" }] } },
    both: { ...retirements, "60": { ...retirements["60"], no_replacement: { reason: "x" } } },
    neither: { ...retirements, "60": { removed_on: null, evidence: "x" } },
    empty: { ...retirements, "60": { ...retirements["60"], replaced_by: [] } },
    duplicate: { ...retirements, "60": { ...retirements["60"], replaced_by: [{ operation: "fabric/58" }, { operation: "fabric/58" }] } },
    date: { ...retirements, "60": { ...retirements["60"], removed_on: "October 2026" } },
    missing_date: { ...retirements, "60": { evidence: "x", replaced_by: [{ operation: "fabric/58" }] } },
    evidence: { ...retirements, "60": { ...retirements["60"], evidence: " " } },
    extra: { ...retirements, "60": { ...retirements["60"], note: "x" } },
    blank_when: { ...retirements, "60": { ...retirements["60"], replaced_by: [{ operation: "fabric/58", when: "" }] } },
    blank_reason: { ...retirements, "62": { ...retirements["62"], no_replacement: { reason: "" } } },
  };
  for (const [name, retired] of Object.entries(cases)) {
    const inspection = await inspectCorpus(await corpus(t, { retired }));
    assert.equal(inspection.valid, false, name);
    assert.match(inspection.problem, /retirement record of fabric\/6[02]/u, name);
  }
  assert.equal((await inspectCorpus(await corpus(t, { retired: {} }))).valid, true);
});

test("a revision reports its retired operations, and a change counts newly retired operations apart from changed ones", async () => {
  const text = (index) => async (path) => {
    if (path === "index.json") return JSON.stringify(index);
    if (path === "value-source-rules.json") return JSON.stringify(rules());
    throw new Error("missing");
  };
  const before = await corpusRevision(text({ ids: { fabric: { 58: {}, 60: {} } } }));
  const after = await corpusRevision(text({ ids: { fabric: { 58: {}, 60: { retired: retirements["60"] } } } }));
  assert.deepEqual(after.retired, ["fabric/60"]);
  const change = corpusChange(before, after, ["fabric/60/what-it-does.md", "fabric/58/search-terms.md"]);
  assert.deepEqual(change, { added: [], removed: [], changed: ["fabric/58"], retired: ["fabric/60"] });
});
