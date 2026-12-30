import assert from "node:assert/strict";
import test from "node:test";
import { shapeViolations } from "../dist/src/sources/shape.js";

const violations = (outcome) => shapeViolations({ member: "body:size", values: ["Large"], error_code: "SizeRefused", correction: "Leave size out.", ...outcome }, "service_refusal", 10);
const exactlyOne = ["exactly one of http_status, accepted_then_failed is required at $"];

test("a service refusal states exactly one of the answered status and the failure of accepted work", () => {
  assert.deepEqual(violations({ http_status: 400 }), []);
  assert.deepEqual(violations({ accepted_then_failed: true }), []);
  assert.deepEqual(violations({ http_status: 400, accepted_then_failed: true }), exactlyOne);
  assert.deepEqual(violations({}), exactlyOne);
  assert.deepEqual(violations({ accepted_then_failed: false }), ["expected constant:true at $.accepted_then_failed"]);
});
