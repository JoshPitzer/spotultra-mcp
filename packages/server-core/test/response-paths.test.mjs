import assert from "node:assert/strict";
import test from "node:test";
import { executorSettings, loadOperationContractJson } from "../dist/src/index.js";

const secret = { kind: "credential", when: "always" };
const member = (name, sensitivity) => ({ name, type: "string", always_present: true, ...(sensitivity ? { sensitivity } : {}) });
const variant = (status, members) => ({ status, lifecycle: { kind: "terminal" }, root: { type: "object" }, members });
const document = (variants) => ({
  document: "operation-contract", plane: "Fabric", spotultra_id: "70", operation: "Things_Create", method: "POST", path: "/v1/things", host: "api.fabric.microsoft.com",
  response: { variants },
});
const load = (value) => loadOperationContractJson(JSON.stringify(value), executorSettings.contract);

test("response path aggregation preserves first-seen selectable order and sorts unique withheld paths", () => {
  const loaded = load(document([
    variant(200, [member("z"), member("zSecret", secret), member("common"), member("aSecret", secret)]),
    variant(201, [member("common"), member("b"), member("aSecret", secret), member("mSecret", secret)]),
  ]));
  assert.deepEqual(loaded.selectablePaths, ["response:z", "response:common", "response:b"]);
  assert.deepEqual(loaded.credentialMaterialWithheld, ["response:aSecret", "response:mSecret", "response:zSecret"]);
  assert.ok(Object.isFrozen(loaded.selectablePaths));
  assert.ok(Object.isFrozen(loaded.credentialMaterialWithheld));
  assert.throws(() => loaded.selectablePaths.push("response:new"), TypeError);
  assert.throws(() => loaded.credentialMaterialWithheld.reverse(), TypeError);
  assert.deepEqual(loaded.responseVariants[0].selectablePaths, ["response:z", "response:common"]);
});

test("empty aggregate selectable paths stay frozen and empty withheld metadata stays omitted", () => {
  const loaded = load(document([{ status: 204, lifecycle: { kind: "terminal" } }]));
  assert.deepEqual(loaded.selectablePaths, []);
  assert.ok(Object.isFrozen(loaded.selectablePaths));
  assert.equal(Object.hasOwn(loaded, "credentialMaterialWithheld"), false);
});

test("request descriptor errors precede response descriptor errors", () => {
  const value = document([variant(200, [member("responseDuplicate"), member("responseDuplicate")])]);
  value.query_parameters = { members: [
    { name: "requestDuplicate", type: "string", required: false },
    { name: "requestDuplicate", type: "string", required: false },
  ] };
  assert.throws(() => load(value), { code: "invalid_contract", path: "requestDuplicate" });
});

test("response descriptor errors precede later request control errors", () => {
  const value = document([variant(200, [member("responseDuplicate"), member("responseDuplicate")])]);
  value.body = { required: true, root: { type: "object" }, additional_properties_allowed: false,
    members: [{ name: "name", type: "string", required: true }], required_wrappers: "invalid" };
  assert.throws(() => load(value), { code: "invalid_contract", path: "responseDuplicate" });
  value.response.variants = [variant(200, [member("id")])];
  assert.throws(() => load(value), { code: "invalid_contract" });
});
