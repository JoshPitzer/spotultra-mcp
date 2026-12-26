import assert from "node:assert/strict";
import { test } from "node:test";
import { loadOperationCorpus, shared } from "@spotultra/server-core";
import { checkOperations } from "../dist/src/operations/bindings.js";
import { deployRoles, loadDeployPolicy } from "../dist/src/operations/deploy-policy.js";
import { errors } from "./support/config.mjs";
import { corpusRoot } from "./support/corpus.mjs";

const corpus = await loadOperationCorpus({ corpus_root: corpusRoot });
const checked = await checkOperations(corpus.catalog, []);
const path = shared.corpus.cli_deployment;
const document = JSON.parse(await corpus.catalog.readText(path, shared.limits.contract_max_bytes));
const invalid = { code: errors.deploy_policy_invalid.code };

test("deployment selects only the nine supported operations and the notebook payload format", async () => {
  const policy = await loadDeployPolicy(corpus, checked);
  for (const [type, create, update, format] of [
    ["SemanticModel", "fabric/581", "fabric/587"],
    ["Report", "fabric/568", "fabric/573"],
    ["Lakehouse", "fabric/411"],
    ["Notebook", "fabric/509", "fabric/519", "ipynb"],
    ["DataPipeline", "fabric/200", "fabric/213"],
  ]) {
    const roles = deployRoles(checked.operations, type, policy);
    assert.equal(roles.create.workspace.id, create);
    assert.equal(roles.update?.workspace.id, update);
    assert.equal(roles.format, format);
  }
  assert.equal(deployRoles(checked.operations, "constructor", policy), undefined);
  assert.deepEqual(policy.failureMessage, ["error", "message"]);
  assert.ok(Object.isFrozen(policy.mappings) && Object.isFrozen(policy.mappings.Report));
});

test("deployment refuses unbound, mismatched and duplicate capabilities", async () => {
  for (const change of [
    p => { p.kinds.report.create = "create_semantic_model"; },
    p => { p.kinds.report.update = "delete_model"; },
    p => { p.kinds.profiling_lakehouse.update = "update_report"; },
    p => { p.kinds.report.format = "pbix"; },
    p => { p.kinds.report.create = "constructor"; },
    p => { p.kinds.new_type = p.kinds.report; },
    p => { delete p.kinds.semantic_model; },
    p => { p.failure_message = "constructor.message"; },
    p => { p.item_id = "missing"; },
    p => { p.item_id = "workspaceId"; },
    p => { p.item_type = "missing"; },
  ]) {
    const copy = structuredClone(document);
    change(copy);
    const { catalog } = corpus;
    const fake = { ...catalog, readText: async (file, limit) => file === path ? JSON.stringify(copy) : catalog.readText(file, limit) };
    await assert.rejects(loadDeployPolicy({ ...corpus, catalog: fake }, checked), invalid, String(change));
  }
});

test("missing request fields, incompatible enums and a changed report URL block deployment", async () => {
  for (const [role, change] of [
    ["create_notebook", op => { op.slots.find(slot => slot.name === "definition.format").descriptor.type = "integer"; }],
    ["update_pipeline", op => { op.slots.find(slot => slot.name === "definition.parts").descriptor.items.members.find(m => m.name === "payloadType").permitted_values = ["other"]; }],
    ["create_report", op => { op.contract.responseVariants[0].root.members.find(m => m.name === "id").format = "other"; }],
    ["read_report", op => { op.contract.responseVariants[0].root.members.find(m => m.name === "webUrl").name = "other"; }],
  ]) {
    const id = checked.operations[role].workspace.id;
    const resolved = new Map(checked.resolved);
    const operation = structuredClone(resolved.get(id));
    change(operation);
    resolved.set(id, operation);
    await assert.rejects(loadDeployPolicy(corpus, { ...checked, resolved }), invalid, role);
  }
});
