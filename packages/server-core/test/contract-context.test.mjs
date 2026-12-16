import assert from "node:assert/strict";
import test from "node:test";
import { executorSettings, loadOperationContractJson } from "../dist/src/index.js";
import { consumeNode } from "../dist/src/contracts/validation/budget.js";
import { createContractValidationContext, lifecyclePlanePermitted } from "../dist/src/contracts/validation/options.js";
import { isPrivateArtifactFilename, isPrivateArtifactMediaType } from "../dist/src/contracts/transport/artifacts.js";

const options = (limits = {}, lifecyclePlanes) => ({
  limits: { ...executorSettings.contract.limits, ...limits },
  ...(lifecyclePlanes === undefined ? {} : { lifecyclePlanes }),
});
const invalid = (error) => error.code === "invalid_contract";

test("node validators use independent explicit contexts and retain inclusive limits", async () => {
  const small = createContractValidationContext(options({ maxNodes: 1, maxDepth: 1 }));
  const large = createContractValidationContext(options({ maxNodes: 2, maxDepth: 2 }));
  const first = { count: 0 };
  const second = { count: 0 };
  await Promise.all([
    (async () => {
      consumeNode(small, first, 1);
      await Promise.resolve();
      assert.throws(() => consumeNode(small, first, 1), invalid);
    })(),
    (async () => {
      consumeNode(large, second, 2);
      await Promise.resolve();
      consumeNode(large, second, 2);
    })(),
  ]);
  assert.throws(() => consumeNode(small, { count: 0 }, 2), invalid);
});

test("per-load contexts freeze limits and nested plane snapshots without freezing callers", () => {
  const original = options({ maxNodes: 1 }, { fabric_core_lro: ["Fabric"] });
  const context = createContractValidationContext(original);
  original.limits.maxNodes = 2;
  original.lifecyclePlanes.fabric_core_lro.push("PowerBI");
  assert.equal(context.limits.maxNodes, 1);
  assert.equal(lifecyclePlanePermitted(context, "fabric_core_lro", "Fabric"), true);
  assert.equal(lifecyclePlanePermitted(context, "fabric_core_lro", "PowerBI"), false);
  for (const value of [context, context.limits, context.lifecyclePlanes, context.lifecyclePlanes.fabric_core_lro]) {
    assert.ok(Object.isFrozen(value));
  }
  assert.equal(lifecyclePlanePermitted(context, "unspecified_kind", "PowerBI"), true);
  assert.equal(lifecyclePlanePermitted(createContractValidationContext(options()), "fabric_core_lro", "PowerBI"), true);
});

test("context creation preserves invalid option error codes", () => {
  for (const input of [undefined, {}, { limits: null }, options({ maxNodes: 0 }), options({ maxDepth: 1.5 })]) {
    assert.throws(() => createContractValidationContext(input), invalid);
    assert.throws(() => loadOperationContractJson("{}", input), invalid);
  }
});

test("artifact predicates keep explicit-limit and missing-limit behavior outside loading", () => {
  assert.equal(isPrivateArtifactFilename("file.txt"), false);
  assert.equal(isPrivateArtifactMediaType("text/plain"), false);
  assert.equal(isPrivateArtifactFilename("file.txt", { maxPrivateFilenameLength: 8 }), true);
  assert.equal(isPrivateArtifactFilename("file.txt", { maxPrivateFilenameLength: 7 }), false);
  assert.equal(isPrivateArtifactMediaType("text/plain", { maxPrivateMediaTypeLength: 10 }), true);
  assert.equal(isPrivateArtifactMediaType("text/plain", { maxPrivateMediaTypeLength: 9 }), false);
});

test("contract selectors use closed shapes and reject duplicate keys before execution", () => {
  const contract = {
    document: "operation-contract", plane: "Fabric", spotultra_id: "1", operation: "Things_Get",
    method: "GET", path: "/v1/things", host: "api.fabric.microsoft.com", execution_identity: "either",
    response: { variants: [{ status: 200, lifecycle: { kind: "terminal" }, root: { type: "object" }, members: [{ name: "id", type: "string", always_present: true }] }] },
  };
  const selector = { conditions: [{ location: "query", name: "detail", operator: "absent" }] };
  const json = JSON.stringify({ ...contract, selector });
  assert.deepEqual(JSON.parse(JSON.stringify(loadOperationContractJson(json, options()).sourceDocument.selector)), selector);
  for (const malformed of [
    json.replace('"selector":', '"selector":{},"selector":'),
    json.replace('"name":"detail"', '"name":"other","name":"detail"'),
    json.replace('"absent"', '"equals"'),
    json.replace('"absent"', '"absent","value":"extra"'),
  ]) assert.throws(() => loadOperationContractJson(malformed, options()), invalid);
});
