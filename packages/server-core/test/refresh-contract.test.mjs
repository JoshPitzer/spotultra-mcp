import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { executorSettings } from "../dist/src/index.js";
import { loadOperationContractJson } from "../dist/src/contracts/index.js";

const settings = JSON.parse(readFileSync(new URL("./support/settings.json", import.meta.url), "utf8"));
const root = process.env[settings.corpus_environment_variable] ?? fileURLToPath(new URL(settings.sibling_corpus, new URL("./support/settings.json", import.meta.url)));
const read = id => JSON.parse(readFileSync(join(root, "power-bi", String(id), "operation-contract/operation-contract.json"), "utf8"));
const load = text => loadOperationContractJson(text, executorSettings.contract);

test("each refresh role has one declaration and one same-plane reference", () => {
  for (const [role, owner, personal] of [["model", 164, 93], ["start", 184, 111], ["history", 183, 110]]) {
    const contract = load(JSON.stringify(read(owner)));
    const reference = load(JSON.stringify(read(personal))).sourceDocument.refresh;
    assert.equal(contract.sourceDocument.refresh.role, role);
    assert.equal(reference.role, role);
    assert.equal(reference.from.plane, contract.plane);
    assert.equal(reference.from.spotultra_id, contract.spotultraId);
    assert.ok(Object.isFrozen(reference.from) && Object.isFrozen(contract.sourceDocument.refresh));
  }
});

test("the contract loader rejects mixed declarations, wrong roles and malformed refresh settings", () => {
  for (const [id, change] of [
    [93, p => { p.value = false; }],
    [93, p => { p.from.spotultra_id = "93"; }],
    [110, p => { p.from.plane = "Fabric"; }],
    [111, p => { p.role = "history"; }],
    [164, p => { p.value = "false"; }],
    [164, p => { p.role = "unknown"; }],
    [184, p => { p.request.full.apply_policy = 1; }],
    [184, p => { p.not_refreshable.extra = false; }],
    [184, p => { p.daily_refresh_limit_status = p.not_refreshable.refused_status; }],
    [183, p => { delete p.history.id; }],
    [183, p => { p.history.latest_top = 2; }],
    [183, p => { p.error_code_members = [[]]; }],
    [183, p => { p.history_completion.pending_values = []; }],
    [183, p => { p.correlation.case_sensitive = 0; }],
  ]) {
    const contract = read(id);
    change(contract.refresh);
    assert.throws(() => load(JSON.stringify(contract)), { message: "Operation contract is invalid" }, String(change));
  }
});

test("a repeated refresh key cannot mask a different value", () => {
  const json = JSON.stringify(read(183));
  for (const key of ["refresh", "correlation", "case_sensitive", "latest_top"]) {
    const token = JSON.stringify(key) + ":";
    const duplicate = json.replace(token, token + "null," + token);
    assert.notEqual(duplicate, json);
    assert.deepEqual(JSON.parse(duplicate), JSON.parse(json));
    assert.throws(() => load(duplicate), { message: "Operation contract is invalid" });
  }
});
