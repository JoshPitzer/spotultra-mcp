import assert from "node:assert/strict";
import test from "node:test";
import { loadOperationCorpus, executorSettings } from "@spotultra/server-core";
import { loadOperationContractJson } from "../../../server-core/dist/src/contracts/index.js";
import { checkOperations } from "../dist/src/operations/bindings.js";
import { loadShortcutPolicy } from "../dist/src/operations/shortcut-policy.js";
import { corpusRoot } from "./support/corpus.mjs";
import { errors } from "./support/config.mjs";

const { catalog } = await loadOperationCorpus({ corpus_root: corpusRoot });
const checked = await checkOperations(catalog, []);
const create = checked.operations.create_shortcut.workspace;
const lookup = checked.operations.read_shortcut.workspace;

function fixture(id, change) {
  const resolved = new Map(checked.resolved);
  const operation = structuredClone(resolved.get(id));
  change(operation);
  resolved.set(id, operation);
  return { ...checked, resolved };
}

test("only a declared conflict choice and matching read can be used for shortcut execution", () => {
  const policy = loadShortcutPolicy(checked);
  assert.equal(policy.conflict, "CreateOrOverwrite");
  assert.ok(Object.isFrozen(policy));
  const changed = fixture(create.id, o => { o.contract.sourceDocument.shortcut.conflict_policy = "Abort"; });
  assert.equal(loadShortcutPolicy(changed).conflict, "Abort");
  assert.equal(policy.conflict, "CreateOrOverwrite");
  for (const [id, change] of [
    [create.id, o => { delete o.contract.sourceDocument.shortcut; }],
    [create.id, o => { o.contract.sourceDocument.shortcut.conflict_policy = "Unsupported"; }],
    [create.id, o => { o.contract.sourceDocument.shortcut.read.spotultra_id = "378"; }],
    [create.id, o => { o.contract.sourceDocument.shortcut.read.extra = true; }],
    [lookup.id, o => { o.contract.method = "POST"; }],
    [lookup.id, o => { o.contract.host = "other.invalid"; }],
    [lookup.id, o => { o.contract.path += "/extra"; }],
  ]) assert.throws(() => loadShortcutPolicy(fixture(id, change)), { code: errors.shortcut_policy_invalid.code }, String(change));
});

test("workspace and shortcut declarations are closed and cannot be overridden by duplicate keys", () => {
  const load = text => loadOperationContractJson(text, executorSettings.contract);
  for (const [binding, key] of [[create, "shortcut"], [checked.operations.read_workspace.workspace, "workspace"]]) {
    const raw = structuredClone(checked.resolved.get(binding.id).contract.sourceDocument);
    const text = JSON.stringify(raw);
    const token = JSON.stringify(key) + ":";
    const duplicate = text.replace(token, token + "null," + token);
    assert.notEqual(duplicate, text);
    assert.throws(() => load(duplicate), { message: "Operation contract is invalid" });
    raw[key].extra = true;
    assert.throws(() => load(JSON.stringify(raw)), { message: "Operation contract is invalid" });
  }
});
