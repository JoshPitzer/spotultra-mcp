import assert from "node:assert/strict";
import test from "node:test";
import { executorSettings, loadOperationContractJson } from "../dist/src/index.js";
import { projectOperationResponse } from "../dist/src/responses/project.js";

const limits = { ...executorSettings.limits.projection, minMaxBytes: 1 };
const contract = (members) => loadOperationContractJson(JSON.stringify({
  document: "operation-contract", plane: "Fabric", spotultra_id: "1", operation: "Things_List", method: "GET",
  path: "/v1/things", host: "api.fabric.microsoft.com", execution_identity: "either",
  response: { variants: [{ status: 200, lifecycle: { kind: "terminal" }, root: { type: "object" }, members }] },
}), executorSettings.contract);
const collection = contract([{ name: "value", type: "array", always_present: true, items: { type: "string" } }]);
const raw = { value: Array(4).fill("é".repeat(100)) };
const bytes = (value) => Buffer.byteLength(JSON.stringify(value));
const padded = (candidate) => ({ candidate, padding: "x".repeat(1000) });
const project = (maxBytes, frame, extra = {}) => projectOperationResponse(collection, raw,
  { select: ["response:value[]"], maxItems: 4, maxBytes }, { limits, status: 200, frame, ...extra });

test("the initial candidate fits at its exact framed UTF-8 byte limit and is deeply frozen", () => {
  const frame = (candidate) => ({ envelope: candidate, label: "é" });
  const expected = project(8192);
  const seen = [];
  const result = project(bytes(frame(expected)), (candidate) => { seen.push(candidate.data.value.length); return frame(candidate); });
  assert.deepEqual(result, expected);
  assert.deepEqual(seen, [4]);
  assert.ok(Object.isFrozen(result));
  assert.ok(Object.isFrozen(result.data.value));
});

test("binary search returns the largest exact-fit candidate in the original attempt order", () => {
  const exact = projectOperationResponse(collection, raw, { select: ["response:value[]"], maxItems: 2, maxBytes: 8192 }, { limits, status: 200 });
  const seen = [];
  const result = project(bytes(padded(exact)), (candidate) => { seen.push(candidate.data.value.length); return padded(candidate); });
  assert.deepEqual(result, exact);
  assert.deepEqual(seen, [4, 1, 2, 3]);
});

test("zero-item candidates are attempted and can fit, while refusal reports the initial byte count", () => {
  const seen = [];
  const result = project(1000, (candidate) => { seen.push(candidate); return padded(candidate); });
  assert.equal(result.code, "projection_too_large");
  assert.deepEqual(seen.map((candidate) => candidate.data.value.length), [4, 1, 0]);
  assert.deepEqual(result.diagnostic, { constraint: "max_bytes", limit: 1000, observed: bytes(padded(seen[0])) });
  assert.equal(Object.getOwnPropertyDescriptor(result, "diagnostic").enumerable, false);
  const zero = project(bytes(padded(seen.at(-1))), padded);
  assert.deepEqual(zero.data.value, []);
  assert.deepEqual(zero.truncated, ["response:value"]);
  assert.ok(Object.isFrozen(zero));
});

test("noncollection overflow is refused after one attempt", () => {
  const scalar = contract([{ name: "name", type: "string", always_present: true }]);
  const seen = [];
  const result = projectOperationResponse(scalar, { name: "éé" }, { select: ["response:name"], maxBytes: 1000 }, {
    limits, status: 200, frame: (candidate) => { seen.push(candidate); return padded(candidate); },
  });
  assert.equal(seen.length, 1);
  assert.deepEqual(result.diagnostic, { constraint: "max_bytes", limit: 1000, observed: bytes(padded(seen[0])) });
});

test("work exhaustion keeps the budget refusal without an observed byte count", () => {
  const result = project(1000, padded, { limits: { ...limits, workUnits: 1 } });
  assert.equal(result.code, "projection_too_large");
  assert.deepEqual(result.diagnostic, { constraint: "projection_budget", limit: 1000 });
});

test("shape refusals and credential-only outcomes bypass the byte search", () => {
  const invalid = projectOperationResponse(collection, { value: 12 }, { select: ["response:value[]"], maxBytes: 1 }, { limits, status: 200 });
  assert.equal(invalid.code, "response_contract_violation");
  const secret = contract([{ name: "token", type: "string", always_present: true, sensitivity: { kind: "credential", when: "always" } }]);
  const result = projectOperationResponse(secret, { token: "secret" }, { select: [], maxBytes: 8192 }, {
    limits, status: 200, frame: () => { assert.fail("credential-only results do not build a frame"); },
  });
  assert.equal(result.outcome, "credential_material_withheld");
  assert.deepEqual(result.credentialMaterialWithheld, ["response:token"]);
  assert.ok(Object.isFrozen(result));
});
