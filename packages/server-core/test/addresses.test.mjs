import assert from "node:assert/strict";
import test from "node:test";
import { addressParts, isReturnedAddress, requestAddress, returnedValue } from "../dist/src/sources/index.js";

test("an address splits at its first separator, and one without a separator has no section and is unknown", () => {
  assert.deepEqual(addressParts("response:value[].id"), { section: "response", path: "value[].id" });
  assert.deepEqual(addressParts("path_parameters:a:b"), { section: "path_parameters", path: "a:b" });
  assert.deepEqual(addressParts("path.resultId"), { section: "", path: "path.resultId" });
  assert.equal(isReturnedAddress("response.id"), false);
  assert.equal(returnedValue({ id: "x" }, "response.id", () => "header"), undefined);
  assert.equal(requestAddress("path.resultId"), undefined);
});
