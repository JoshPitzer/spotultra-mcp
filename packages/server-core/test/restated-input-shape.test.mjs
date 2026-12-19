import assert from "node:assert/strict";
import test from "node:test";
import { shapeViolations } from "../dist/src/sources/shape.js";

const list = { records: "response:value[]", scope: "caller", paging: { by: "none" }, show: ["response:value[].displayName"], conditions: [] };
const stated = { member: "response:value[].workspaceId", input: "path_parameters:workspaceId", basis: "rule:restated-input" };
const valid = (value) => assert.deepEqual(shapeViolations(value, "list_entry", 10), [], JSON.stringify(value));
const invalid = (value) => assert.notDeepEqual(shapeViolations(value, "list_entry", 10), [], JSON.stringify(value));

test("a list may name record members that restate an input, each with its member, input and basis, and evidence or a reason", () => {
  valid(list);
  valid({ ...list, restates: [{ ...stated, evidence: "The workspace ID." }] });
  valid({ ...list, restates: [{ ...stated, basis: "ruling:RI-EXAMPLE", reason: "The source states it." }] });
  invalid({ ...list, restates: [{ member: stated.member, input: stated.input }] });
  invalid({ ...list, restates: [{ ...stated, member: "path_parameters:workspaceId" }] });
  invalid({ ...list, restates: [{ ...stated, input: "response:value[].id" }] });
  invalid({ ...list, restates: [{ ...stated, other: true }] });
  invalid({ ...list, restates: stated });
});
