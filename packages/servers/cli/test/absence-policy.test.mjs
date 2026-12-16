import assert from "node:assert/strict";
import test from "node:test";
import { loadOperationCorpus } from "@spotultra/server-core";
import { loadItemDiagnostics } from "../dist/src/operations/item-diagnostics.js";
import { loadAbsencePolicy } from "../dist/src/operations/absence-policy.js";
import { read, notFoundReply, failureOf } from "../dist/src/operations/call.js";
import { checkOperations } from "../dist/src/operations/bindings.js";
import { corpusRoot } from "./support/corpus.mjs";
import { errors } from "./support/config.mjs";

const corpus = await loadOperationCorpus({ corpus_root: corpusRoot });
const checked = await checkOperations(corpus.catalog);
const policy = await loadAbsencePolicy(corpus, checked);
const itemDiagnostics = await loadItemDiagnostics(corpus, checked);

test("only the exact declared status, service code and recovery read establish absence", () => {
  for (const [id, expected, other] of [
    ["power-bi/164", "PowerBIEntityNotFound", "ItemNotFound"],
    ["fabric/381", "ItemNotFound", "PowerBIEntityNotFound"],
  ]) {
    assert.ok(policy.matches(id, 404, expected));
    assert.equal(itemDiagnostics.classify(id, 404, expected), "item_not_found");
    for (const [status, code] of [
      [404, other], [404, undefined], [404, "Forbidden"], [404, "UnknownError"], [404, [expected]],
      [404, expected.toLowerCase()], ["404", expected], [401, expected], [403, expected], [500, expected],
    ]) {
      assert.equal(policy.matches(id, status, code), false);
      assert.equal(itemDiagnostics.classify(id, status, code), undefined);
    }
  }
});

test("an absent parent can explain a connections error but never settle a write", () => {
  assert.equal(itemDiagnostics.classify("fabric/353", 404, "ItemNotFound"), "item_not_found");
  assert.equal(policy.matches("fabric/353", 404, "ItemNotFound"), false);
  assert.equal(itemDiagnostics.classify("fabric/353", 404, "PowerBIEntityNotFound"), undefined);
  assert.equal(policy.matches("power-bi/93", 404, "ItemNotFound"), false);
  assert.equal(itemDiagnostics.classify("power-bi/93", 404, "ItemNotFound"), "item_not_found");
  for (const id of ["onelake/43", "fabric/113", "power-bi/163", "fabric/378", "other/1"]) {
    for (const code of ["ItemNotFound", "PowerBIEntityNotFound", "PathNotFound", undefined]) {
      assert.equal(policy.matches(id, 404, code), false);
      const expected = id === "onelake/43" && code === "PathNotFound" ? "path_not_found" : undefined;
      assert.equal(itemDiagnostics.classify(id, 404, code), expected);
    }
  }
});

test("missing declarations, malformed rules and mismatched read identities fail closed", async () => {
  for (const id of ["power-bi/164", "fabric/381", "fabric/353"]) {
    for (const change of [
      contract => { delete contract.absentResponses; },
      contract => { contract.absentResponses[0].status = 403; },
      contract => { contract.absentResponses[0].errorCodes = []; },
      contract => { contract.absentResponses[0].errorCodes.push("Other"); },
      contract => { contract.absentResponses.push(contract.absentResponses[0]); },
      contract => { contract.method = "POST"; },
      contract => { contract.spotultraId = "999999"; },
    ]) {
      const resolved = new Map(checked.resolved);
      const entry = resolved.get(id);
      const contract = structuredClone(entry.contract);
      change(contract);
      resolved.set(id, { ...entry, contract });
      await assert.rejects(loadAbsencePolicy(corpus, { ...checked, resolved }), { code: errors.absence_policy_invalid.code });
    }
  }
});

test("recovery uses only the originating read and never treats uncertain or unrelated 404s as proof", async () => {
  const operations = checked.operations;
  for (const [operation, code, uncertain, absent, advisory] of [
    [operations.read_model.workspace, "PowerBIEntityNotFound", false, true, true],
    [operations.read_model.workspace, "ItemNotFound", false, false, false],
    [operations.read_model.personal, "PowerBIEntityNotFound", false, false, false],
    [operations.read_model.personal, "ItemNotFound", false, false, true],
    [operations.read_model.personal, "ItemNotFound", true, false, false],
    [operations.read_shortcut.workspace, "ItemNotFound", false, true, true],
    [operations.read_shortcut.workspace, "ItemNotFound", true, false, false],
    [operations.read_shortcut.workspace, "EntityNotFound", false, false, true],
    [operations.read_shortcut.workspace, "EntityNotFound", true, false, false],
    [operations.item_connections.workspace, "EntityNotFound", false, false, true],
    [operations.item_connections.workspace, "EntityNotFound", true, false, false],
    [operations.item_connections.workspace, "ItemNotFound", false, false, true],
    [operations.read_report.workspace, "PowerBIEntityNotFound", false, false, true],
    [operations.read_report.workspace, "PowerBIEntityNotFound", true, false, false],
    [operations.refresh_history.workspace, "ItemNotFound", false, false, true],
    [operations.read_file.workspace, "ItemNotFound", false, false, false],
    [operations.read_file.workspace, undefined, false, false, false],
  ]) {
    const text = JSON.stringify({ http_status: 404, error_code: code, outcome_uncertain: uncertain });
    const call = {
      policies: { absence: policy, itemDiagnostics, responses: { collection: () => undefined } },
      executor: { send: async () => ({ outcome: "failed", text }) },
      identities: checked.identities, redact: x => x,
    };
    const reply = await read(call, operation, {});
    assert.equal(notFoundReply(reply), absent, operation.id);
    assert.equal(failureOf(reply).code === errors.item_not_found.code, advisory, operation.id);
  }
});

test("EntityNotFound is advisory only for the two reviewed Fabric reads", () => {
  const reviewed = new Set(["fabric/353", "fabric/381"]);
  for (const id of new Set([...checked.resolved.keys(), "power-bi/186", "power-bi/113"])) {
    assert.equal(itemDiagnostics.classify(id, 404, "EntityNotFound"), reviewed.has(id) ? "item_not_found" : undefined, id);
    assert.equal(policy.matches(id, 404, "EntityNotFound"), false, id);
    for (const [status, code] of [[403, "EntityNotFound"], [404, "NotFound"], [404, "entitynotfound"], [404, undefined]]) {
      assert.equal(itemDiagnostics.classify(id, status, code), undefined, id);
      assert.equal(policy.matches(id, status, code), false, id);
    }
  }
});
