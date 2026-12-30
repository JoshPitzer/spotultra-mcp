import assert from "node:assert/strict";
import test from "node:test";
import { requiredWrapperResolves } from "../dist/src/contracts/controls/paths.js";

test("a required wrapper resolves through flattened member names at any depth", () => {
  const flat = [{ name: "creationPayload.scope.type", type: "string" }, { name: "creationPayload.scope.id", type: "string" }];
  assert.equal(requiredWrapperResolves(flat, "creationPayload.scope"), true);
  assert.equal(requiredWrapperResolves(flat, "creationPayload"), true);
  assert.equal(requiredWrapperResolves(flat, "creationPayload.other"), false);
  assert.equal(requiredWrapperResolves(flat, "creationPayload.scope.type"), true);
  assert.equal(requiredWrapperResolves(flat, "creationPayload.scope.type.kind"), false);
  const nested = [{ name: "a", type: "object", members: [{ name: "b.c", type: "string" }] }];
  assert.equal(requiredWrapperResolves(nested, "a.b"), true);
  assert.equal(requiredWrapperResolves(nested, "a.d"), false);
});
