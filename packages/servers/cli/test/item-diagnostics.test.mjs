import assert from "node:assert/strict";
import test from "node:test";
import { executorSettings, loadOperationCorpus } from "@spotultra/server-core";
import { loadOperationContractJson } from "../../../server-core/dist/src/contracts/index.js";
import { loadAbsencePolicy } from "../dist/src/operations/absence-policy.js";
import { loadItemDiagnostics } from "../dist/src/operations/item-diagnostics.js";
import { checkOperations } from "../dist/src/operations/bindings.js";
import { failureOf, notFoundReply, read } from "../dist/src/operations/call.js";
import { corpusRoot } from "./support/corpus.mjs";

const corpus = await loadOperationCorpus({ corpus_root: corpusRoot });
const checked = await checkOperations(corpus.catalog, []);
const absence = await loadAbsencePolicy(checked);
const itemDiagnostics = await loadItemDiagnostics(corpus, checked);
const load = text => loadOperationContractJson(text, executorSettings.contract);

test("observed 404s produce item diagnostics only for the matching GET, never recovery for advisory reads", async () => {
  for (const [id, code] of [
    ["power-bi/93", "ItemNotFound"], ["power-bi/101", "ItemNotFound"],
    ["power-bi/102", "ItemNotFound"], ["power-bi/108", "ItemNotFound"],
    ["power-bi/110", "ItemNotFound"], ["power-bi/113", "ItemNotFound"],
    ["power-bi/275", "PowerBIEntityNotFound"],
    ["power-bi/201", "PowerBIEntityNotFound"], ["power-bi/174", "ItemNotFound"],
    ["power-bi/175", "ItemNotFound"], ["power-bi/181", "ItemNotFound"],
    ["power-bi/183", "ItemNotFound"], ["power-bi/186", "ItemNotFound"],
    ["fabric/367", "ItemNotFound"], ["fabric/368", "ItemNotFound"],
  ]) {
    const other = code === "ItemNotFound" ? "PowerBIEntityNotFound" : "ItemNotFound";
    for (const [status, value, expected] of [[404, code, true], [404, other, false], [403, code, false], [404, undefined, false]]) {
      const doc = { http_status: status, error_code: value, request_ids: { requestid: "fixture" } };
      let sent = 0;
      const call = {
        identities: new Map([[id, {}]]), redact: v => v,
        policies: { absence, itemDiagnostics, responses: { collection: () => undefined } },
        executor: { async send() { sent++; return { outcome: "failed", text: JSON.stringify(doc) }; } },
      };
      const reply = await read(call, { id }, {});
      const error = failureOf(reply);
      assert.equal(error.code, expected ? "item_not_found" : "operation_failed", id);
      assert.equal(error.details.http_status, status);
      assert.deepEqual(error.details.request_ids, doc.request_ids);
      assert.equal(notFoundReply(reply), false, id);
      assert.equal(sent, 1);
    }
  }
});

test("changing only one declaration cannot change the other decision", async () => {
  const id = checked.operations.read_model.workspace.id;
  const original = checked.resolved.get(id);
  for (const change of ["diagnostic", "recovery"]) {
    const doc = structuredClone(original.contract.sourceDocument);
    const rule = change === "diagnostic" ? doc.diagnostics.item_not_found : doc.response.variants.find(v => v.lifecycle.kind === "absent").lifecycle;
    rule.error_codes = ["DifferentCode"];
    const contract = load(JSON.stringify(doc));
    const resolved = new Map(checked.resolved).set(id, { ...original, contract });
    const changed = { ...checked, resolved };
    const a = await loadAbsencePolicy(changed);
    const d = await loadItemDiagnostics(corpus, changed);
    assert.equal(d.classify(id, 404, "DifferentCode"), change === "diagnostic" ? "item_not_found" : undefined);
    assert.equal(a.matches(id, 404, "DifferentCode"), change === "recovery");
    assert.equal(d.classify(id, 404, "PowerBIEntityNotFound"), change !== "diagnostic" ? "item_not_found" : undefined);
    assert.equal(a.matches(id, 404, "PowerBIEntityNotFound"), change !== "recovery");
  }
});

test("diagnostics must be explicit and cannot specify retry or recovery behavior", async () => {
  const id = checked.operations.read_model.workspace.id;
  const entry = checked.resolved.get(id);
  const raw = entry.contract.sourceDocument;
  for (const change of [
    d => { d.status = 403; }, d => { d.error_codes = []; }, d => { d.error_codes = ["*"]; },
    d => { d.error_codes.push(d.error_codes[0]); }, d => { d.retry = true; },
    d => { d.recover_uncertain_write = true; },
  ]) {
    const doc = structuredClone(raw);
    change(doc.diagnostics.item_not_found);
    assert.throws(() => load(JSON.stringify(doc)), { message: "Operation contract is invalid" });
  }
  const text = JSON.stringify(raw);
  for (const key of ["diagnostics", "item_not_found", "error_codes"]) {
    const token = JSON.stringify(key) + ":";
    const duplicate = text.replace(token, token + "null," + token);
    assert.notEqual(text, duplicate);
    assert.throws(() => load(duplicate), { message: "Operation contract is invalid" });
  }
  const { diagnostics, ...without } = raw;
  const contract = load(JSON.stringify(without));
  const resolved = new Map(checked.resolved).set(id, { ...entry, contract });
  await assert.rejects(loadItemDiagnostics(corpus, { ...checked, resolved }), { code: "cli_item_diagnostics_invalid" });
  assert.equal((await loadAbsencePolicy({ ...checked, resolved })).matches(id, 404, "PowerBIEntityNotFound"), true);
});

test("only the bound file read can report path_not_found, without settling a write", async () => {
  const file = checked.operations.read_file.workspace;
  for (const id of checked.resolved.keys()) {
    assert.equal(itemDiagnostics.classify(id, 404, "PathNotFound"), id === file.id ? "path_not_found" : undefined);
    assert.equal(absence.matches(id, 404, "PathNotFound"), false);
  }
  for (const [status, code, uncertain, expected] of [
    [404, "PathNotFound", false, "path_not_found"],
    [404, "PathNotFound", true, "outcome_uncertain"],
    [404, "ItemNotFound", false, "operation_failed"],
    [404, "pathnotfound", false, "operation_failed"],
    [404, undefined, false, "operation_failed"],
    [403, "PathNotFound", false, "operation_failed"],
  ]) {
    const doc = { http_status: status, error_code: code, outcome_uncertain: uncertain, request_ids: { requestid: "probe" } };
    const call = { identities: checked.identities, redact: v => v, policies: { absence, itemDiagnostics, responses: { collection: () => undefined } },
      executor: { send: async () => ({ outcome: "failed", text: JSON.stringify(doc) }) } };
    const reply = await read(call, file, {});
    assert.equal(notFoundReply(reply), false);
    assert.equal(failureOf(reply).code, expected);
    assert.deepEqual(failureOf(reply).details.request_ids, doc.request_ids);
  }
});

test("a file diagnostic cannot be missing, mixed with an item diagnostic, or carry recovery instructions", async () => {
  const id = checked.operations.read_file.workspace.id;
  const entry = checked.resolved.get(id);
  const raw = entry.contract.sourceDocument;
  const rule = raw.diagnostics.path_not_found;
  for (const diagnostics of [{}, {...raw.diagnostics, item_not_found: rule},
    {path_not_found: {...rule, retry: true}}, {path_not_found: {...rule, status: 403}},
    {path_not_found: {...rule, error_codes: []}}]) {
    assert.throws(() => load(JSON.stringify({...raw, diagnostics})), {message: "Operation contract is invalid"});
  }
  for (const diagnostics of [undefined, {item_not_found: rule}]) {
    const contract = load(JSON.stringify({...raw, diagnostics}));
    const resolved = new Map(checked.resolved).set(id, {...entry, contract});
    await assert.rejects(loadItemDiagnostics(corpus, {...checked, resolved}), {code: "cli_item_diagnostics_invalid"});
  }
});

test("personal reads cannot borrow a workspace diagnostic or follow the other scope's refresh link", async () => {
  const invalid = { code: "cli_item_diagnostics_invalid" };
  for (const role of ["read_model", "read_report", "data_sources", "read_schedule", "read_directquery_schedule", "refresh_history", "start_refresh"]) {
    const pair = checked.operations[role];
    const operations = { ...checked.operations, [role]: { workspace: pair.workspace } };
    await assert.rejects(loadItemDiagnostics(corpus, { ...checked, operations }), invalid);
    const entry = checked.resolved.get(pair.personal.id);
    const contract = structuredClone(entry.contract);
    if (role === "start_refresh") {
      contract.recovery.read.spotultraId = checked.resolved.get(pair.workspace.id).contract.recovery.read.spotultraId;
    } else {
      delete contract.notFoundDiagnostic;
    }
    const resolved = new Map(checked.resolved).set(pair.personal.id, { ...entry, contract });
    await assert.rejects(loadItemDiagnostics(corpus, { ...checked, resolved }), invalid);
  }
});
