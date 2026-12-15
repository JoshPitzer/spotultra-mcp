import assert from "node:assert/strict";
import test from "node:test";
import { digestHex, loadOperationCorpus } from "@spotultra/server-core";
import { createCliServer } from "../dist/src/server/index.js";
import { serverConfig } from "../dist/src/server/config.js";
import { checkOperations } from "../dist/src/operations/bindings.js";
import { operationFor, slotValues } from "../dist/src/operations/table.js";
import { errors } from "./support/config.mjs";
import { corpusRoot } from "./support/corpus.mjs";
import { bindings } from "./support/bindings.mjs";

const { catalog } = await loadOperationCorpus({ corpus_root: corpusRoot });

function fixture(change, override = {}) {
  const doc = structuredClone(bindings);
  change(doc.operations);
  return {
    ...catalog,
    entry: id => ({ ...catalog.entry(id), ...override[id] }),
    readText: (file, max) => file === "cli-operation-bindings.json" ? Promise.resolve(JSON.stringify(doc)) : catalog.readText(file, max),
  };
}

test("the corpus selects all CLI operations, personal variants, contract digests and input mappings", async () => {
  const { operations, identities } = await checkOperations(catalog);
  assert.equal(identities.size, 45);
  assert.deepEqual(operations, bindings.operations);
  assert.equal(Object.keys(operations).length, 34);
  assert.equal(Object.values(operations).filter(row => row.personal).length, 11);
  for (const row of Object.values(operations)) {
    assert.equal(operationFor(row, false), row.workspace);
    assert.equal(operationFor(row, true), row.personal ?? row.workspace);
    for (const binding of Object.values(row)) {
      const entry = catalog.entry(binding.id);
      assert.deepEqual(identities.get(binding.id), { plane: entry.provider, id: entry.reference_id, operation_sha256: entry.contract_sha256 });
      const values = Object.fromEntries(Object.keys(binding.slots).map(key => [key, key]));
      assert.deepEqual(slotValues(binding, values), Object.fromEntries(Object.entries(binding.slots).map(([key, slot]) => [slot, key])));
      assert.ok(Object.isFrozen(binding.slots) && Object.isFrozen(binding) && Object.isFrozen(row));
    }
  }
});

test("the CLI refuses missing or malformed bindings and cannot acquire new capabilities from a corpus", async () => {
  for (const contents of ["bad json", "{}", JSON.stringify({ ...bindings, admin_path: false }), undefined]) {
    await assert.rejects(checkOperations({ ...catalog, async readText() {
      if (contents === undefined) throw Object.assign(new Error("missing file"), { code: "ENOENT" });
      return contents;
    } }), { code: errors.bindings_invalid.code });
  }
  for (const change of [
    rows => { delete rows.read_model; },
    rows => { rows.other = rows.list_connections; },
    rows => { delete rows.read_model.personal; },
    rows => { rows.delete_model.extra = {}; },
    rows => { rows.read_workspace.workspace.allow_admin = true; },
    rows => { delete rows.read_model.workspace.slots.workspace; },
    rows => { rows.read_model.workspace.slots.workspace = "path:datasetId"; },
    rows => { rows.read_workspace.workspace.slots.extra = "query:other"; },
    rows => { rows.read_workspace.workspace.slots.workspace = 5; },
  ]) await assert.rejects(checkOperations(fixture(change)), { code: errors.bindings_invalid.code });
});

test("a mismatched operation, effect, capability or unusable request field stops startup", async () => {
  for (const change of [
    rows => { rows.read_workspace.workspace.path += "/other"; },
    rows => { rows.read_model.workspace.name = "Other"; },
    rows => { rows.read_model.workspace.id = "power-bi/999999"; },
    rows => { [rows.read_model, rows.delete_model] = [rows.delete_model, rows.read_model]; },
    rows => { [rows.list_connections, rows.list_workspaces] = [rows.list_workspaces, rows.list_connections]; },
    rows => { rows.upload_file.workspace.slots.content = "header:x-ms-version"; },
    rows => { rows.create_shortcut.workspace.slots.target = "body:target.oneLake"; },
    rows => { rows.read_model.personal.slots.item = "path:groupId"; },
    rows => { rows.read_workspace.workspace.slots.workspace = "path:other"; },
  ]) await assert.rejects(checkOperations(fixture(change)), { code: errors.operation_mismatch.code });
  await assert.rejects(checkOperations(fixture(() => {}, { "fabric/113": { effect: "write" } })), { code: errors.operation_mismatch.code });
});

test("MCP rejects administrative and retired operations even when the binding and catalog agree", async () => {
  const path = "/v1/ADMIN/workspaces/{workspaceId}";
  await assert.rejects(checkOperations(fixture(rows => { rows.read_workspace.workspace.path = path; }, { "fabric/113": { path } })), { code: errors.operation_admin.code });
  await assert.rejects(checkOperations(fixture(() => {}, { "fabric/113": { retired: { message: "Retired operation" } } })), { code: "operation_retired" });
});

test("two runtimes can use different corpus IDs, paths and slot names without sharing bindings", async () => {
  const base = catalog.entry("fabric/113");
  const id = "fabric/999999";
  const contract = JSON.parse(await catalog.readText(base.contract_path, 1048576));
  contract.spotultra_id = "999999";
  contract.operation = "Workspaces_Read";
  contract.path = "/v1/workspaces/{workspaceKey}";
  contract.path_parameters.members[0].name = "workspaceKey";
  const text = JSON.stringify(contract);
  const changed = { ...base, id, reference_id: contract.spotultra_id, operation: contract.operation, path: contract.path, contract_sha256: digestHex(text) };
  const alternate = fixture(rows => {
    rows.read_workspace.workspace = { id, name: contract.operation, path: contract.path, slots: { workspace: "path:workspaceKey" } };
  });
  const [first, second] = await Promise.all([checkOperations(catalog), checkOperations({
    ...alternate,
    entry: key => key === id ? changed : catalog.entry(key),
    readText: (file, max) => file === base.contract_path ? Promise.resolve(text) : alternate.readText(file, max),
  })]);
  for (const [runtime, expected, slot] of [[first, base, "path:workspaceId"], [second, changed, "path:workspaceKey"]]) {
    const operation = runtime.operations.read_workspace.workspace;
    assert.equal(operation.id, expected.id);
    assert.equal(runtime.identities.get(operation.id).operation_sha256, expected.contract_sha256);
    assert.deepEqual(slotValues(operation, { workspace: "example" }), { [slot]: "example" });
  }
});

test("server creation rejects unmatched start tools, handlers and status tools before using the runtime", (t) => {
  const tools = serverConfig.tools;
  const original = [...tools];
  t.after(() => tools.splice(0, tools.length, ...original));
  const started = tools.find((tool) => tool.status_tool !== undefined);
  const configurations = [
    [...original, { ...started, key: "unhandled_start" }],
    original.filter((tool) => tool.key !== started.key),
    original.map((tool) => tool.key === started.key ? { ...tool, status_tool: "unconfigured_status" } : tool),
  ];
  for (const configured of configurations) {
    tools.splice(0, tools.length, ...configured);
    assert.throws(() => createCliServer(undefined), { code: errors.tools_unmatched.code });
  }
});
