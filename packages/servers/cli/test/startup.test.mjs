import assert from "node:assert/strict";
import test from "node:test";
import { digestHex, loadOperationCorpus } from "@spotultra/server-core";
import { createCliServer } from "../dist/src/server/index.js";
import { serverConfig } from "../dist/src/server/config.js";
import { checkOperations } from "../dist/src/operations/bindings.js";
import { operationFor, slotValues } from "../dist/src/operations/table.js";
import { errors } from "./support/config.mjs";
import { corpusRoot } from "./support/corpus.mjs";
import { bindingFile, bindingText, bindings, operations as expectedOperations } from "./support/bindings.mjs";

const { catalog } = await loadOperationCorpus({ corpus_root: corpusRoot });

function yaml(rows) {
  return Object.entries(rows).map(([role, row]) => {
    const lines = [`${role}:`];
    for (const [key, value] of Object.entries(row)) {
      if (key === "slots") {
        lines.push("  slots:");
        for (const [name, target] of Object.entries(value)) lines.push(`    ${name}: ${target}`);
      } else lines.push(`  ${key}: ${value}`);
    }
    return lines.join("\n");
  }).join("\n\n") + "\n";
}

function fixture(change, override = {}) {
  const rows = structuredClone(bindings);
  change(rows);
  const text = yaml(rows);
  return {
    ...catalog,
    entry: id => ({ ...catalog.entry(id), ...override[id] }),
    readText: (file, max) => file === bindingFile ? Promise.resolve(text) : catalog.readText(file, max),
  };
}

test("the corpus selects all CLI operations, personal variants, contract digests and input mappings", async () => {
  const { operations, identities } = await checkOperations(catalog);
  assert.equal(identities.size, 45);
  assert.deepEqual(operations, expectedOperations);
  assert.equal(yaml(bindings).replaceAll("\n\n", "\n"), bindingText.replaceAll("\n\n", "\n"));
  const slots = Object.values(operations).flatMap(Object.values).flatMap(binding => Object.values(binding.slots));
  assert.equal(slots.length, 128);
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
  for (const contents of ["bad yaml", "{}", undefined, `${bindingText}admin_path: false\n`]) {
    await assert.rejects(checkOperations({ ...catalog, async readText(file) {
      assert.equal(file, bindingFile);
      if (contents === undefined) throw Object.assign(new Error("missing file"), { code: "ENOENT" });
      return contents;
    } }), { code: errors.bindings_invalid.code });
  }
  for (const change of [
    rows => { delete rows.read_model; },
    rows => { rows.other = rows.list_connections; },
    rows => { delete rows.read_model.personal; },
    rows => { rows.read_workspace.personal = "power-bi/93"; },
    rows => { rows.delete_model.extra = "fabric/1"; },
    rows => { rows.read_workspace.allow_admin = true; },
    rows => { rows.read_workspace.path = "/v1/workspaces/{workspaceId}"; },
    rows => { rows.read_workspace.name = "Workspaces_GetWorkspace"; },
    rows => { delete rows.read_model.slots.workspace; },
    rows => { rows.read_model.slots.workspace = "path:datasetId"; },
    rows => { rows.read_workspace.slots.extra = "query:other"; },
    rows => { rows.read_workspace.slots.workspace = 5; },
    rows => { rows.read_workspace.workspace = "fabric/../113"; },
    rows => { rows.read_workspace.workspace = "fabric/0"; },
    rows => { rows.read_workspace.workspace = "*alias"; },
  ]) await assert.rejects(checkOperations(fixture(change)), { code: errors.bindings_invalid.code }, String(change));
});

test("duplicate roles, columns and slots and hostile YAML keys cannot override a binding", async () => {
  for (const [before, replacement] of [
    ["read_workspace:", "read_workspace:\n  workspace: fabric/113\nread_workspace:"],
    ["  workspace: fabric/113", "  workspace: fabric/113\n  workspace: fabric/113"],
    ["  personal: power-bi/93", "  personal: power-bi/93\n  personal: power-bi/93"],
    ["    workspace: path:workspaceId", "    workspace: path:workspaceId\n    workspace: path:workspaceId"],
    ["read_workspace:", "__proto__:\n  workspace: fabric/113\nread_workspace:"],
    ["  workspace: fabric/113", "  constructor: fabric/113\n  workspace: fabric/113"],
    ["    workspace: path:workspaceId", "    prototype: path:workspaceId\n    workspace: path:workspaceId"],
    ["  workspace: fabric/113", "  <<: *defaults\n  workspace: fabric/113"],
    ["  workspace: fabric/113", "\tworkspace: fabric/113"],
  ]) {
    const text = bindingText.replace(before, replacement);
    assert.notEqual(text, bindingText);
    await assert.rejects(checkOperations({
      ...catalog, readText: (file, max) => file === bindingFile ? Promise.resolve(text) : catalog.readText(file, max),
    }), { code: errors.bindings_invalid.code }, replacement);
  }
});

test("a mismatched operation, effect, capability or unusable request field stops startup", async () => {
  for (const change of [
    rows => { rows.read_model.workspace = "power-bi/999999"; },
    rows => { rows.read_model.personal = rows.read_model.workspace; },
    rows => { [rows.read_model, rows.delete_model] = [rows.delete_model, rows.read_model]; },
    rows => { [rows.list_connections, rows.list_workspaces] = [rows.list_workspaces, rows.list_connections]; },
    rows => { rows.upload_file.slots.content = "header:x-ms-version"; },
    rows => { rows.create_shortcut.slots.target = "body:target.oneLake"; },
    rows => { rows.read_model.personal = rows.read_report.personal; },
    rows => { rows.read_workspace.slots.workspace = "path:other"; },
  ]) await assert.rejects(checkOperations(fixture(change)), { code: errors.operation_mismatch.code }, String(change));
  for (const override of [{ effect: "write" }, { operation: "Other" }, { path: "/v1/other/{workspaceId}" }]) {
    await assert.rejects(checkOperations(fixture(() => {}, { "fabric/113": override })), { code: errors.operation_mismatch.code }, JSON.stringify(override));
  }
});

test("a shared slot must still match the personal contract when the workspace contract is unchanged", async () => {
  const id = bindings.read_model.personal;
  const entry = catalog.entry(id);
  const contract = JSON.parse(await catalog.readText(entry.contract_path, 1048576));
  contract.path = contract.path.replace("{datasetId}", "{datasetKey}");
  contract.path_parameters.members[0].name = "datasetKey";
  const text = JSON.stringify(contract);
  const changed = { ...entry, path: contract.path, contract_sha256: digestHex(text) };
  await assert.rejects(checkOperations({
    ...catalog,
    entry: key => key === id ? changed : catalog.entry(key),
    readText: (file, max) => file === entry.contract_path ? Promise.resolve(text) : catalog.readText(file, max),
  }), { code: errors.operation_mismatch.code });
});

test("MCP rejects administrative and retired operations even when the binding and catalog agree", async () => {
  const path = "/v1/ADMIN/workspaces/{workspaceId}";
  await assert.rejects(checkOperations(fixture(() => {}, { "fabric/113": { path } })), { code: errors.operation_admin.code });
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
    rows.read_workspace = { workspace: id, slots: { workspace: "path:workspaceKey" } };
  });
  const [first, second] = await Promise.all([checkOperations(catalog), checkOperations({
    ...alternate,
    entry: key => key === id ? changed : catalog.entry(key),
    readText: (file, max) => file === base.contract_path ? Promise.resolve(text) : alternate.readText(file, max),
  })]);
  for (const [runtime, expected, slot] of [[first, base, "path:workspaceId"], [second, changed, "path:workspaceKey"]]) {
    const operation = runtime.operations.read_workspace.workspace;
    assert.equal(operation.id, expected.id);
    assert.equal(operation.name, expected.operation);
    assert.equal(operation.path, expected.path);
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
