import assert from "node:assert/strict";
import test from "node:test";
import { shapeViolations } from "../dist/src/sources/shape.js";

const entry = (extra = {}) => ({ input: "body:definition", handed_over_by: [{ operation: "fabric/2", returns: "response:definition" }], ...extra });
const violations = (value) => shapeViolations(value, "content", 10);

test("a content entry may name an item definition by its number, and by nothing else", () => {
  assert.deepEqual(violations(entry()), []);
  assert.deepEqual(violations(entry({ definition_ref: 1 })), []);
  for (const definition_ref of [0, 1.5, "1", null]) assert.notDeepEqual(violations(entry({ definition_ref })), [], JSON.stringify(definition_ref));
});
