import assert from "node:assert/strict";
import test from "node:test";
import { json as sharedJson } from "../../../../test/support/http-response.mjs";
import { json } from "./support/harness.mjs";

test("CLI harness re-exports the shared HTTP fixture", () => {
  assert.equal(json, sharedJson);
});
