import assert from "node:assert/strict";
import test from "node:test";
import { shapeViolations } from "../dist/src/sources/shape.js";
import { isFieldPart, isLiteralPart } from "../dist/src/index.js";

const source = {
  operation: "fabric/410", collection: "/v1/workspaces/{workspaceId}/lakehouses", scope: "caller", records: "response:value[]", identity: "response:value[].id", name: "response:value[].displayName",
  match_on: ["response:value[].displayName"], paging: { by: "none" }, context: [{ input: "path_parameters:workspaceId", from: "path_parameters:workspaceId" }],
};
const rule = {
  when: { member: "body:target.oneLake.path", resolved_by: "onelake/64" },
  record: { source, identity_from: "path_parameters:itemId" },
  parts: [{ literal: "Tables" }, { field: "response:value[].properties.defaultSchema", optional: true }],
  separator: "/",
};
const person = (value) => ({ member: "body:path", required: true, kind: "person", basis: "rule:test", default: value });
const valid = (value) => assert.deepEqual(shapeViolations(person(value), "member", 10), [], JSON.stringify(value));
const invalid = (value) => assert.notDeepEqual(shapeViolations(person(value), "member", 10), [], JSON.stringify(value));

test("a person input's default reads one record of a list, with or without when, and joins input, literal and field parts", () => {
  valid(rule);
  const { when: _when, ...always } = rule;
  valid(always);
  valid({ ...rule, parts: ["body:name", { literal: "x" }, { field: "response:value[].displayName" }] });
  valid({ ...rule, parts: [{ literal: "/" }, { field: "response:value[].displayName" }, { literal: "/" }] });
  valid({ ...rule, parts: [{ field: "response:value[].displayName" }, { field: "response:value[].displayName" }] });
});

test("a default needs its record, at least two parts of the three forms and a non-empty separator", () => {
  const { record: _record, ...unread } = rule;
  invalid(unread);
  invalid({ ...rule, parts: [{ literal: "Tables" }] });
  invalid({ ...rule, parts: [] });
  invalid({ ...rule, parts: [{ literal: "" }, { field: "response:value[].id" }] });
  invalid({ ...rule, parts: [{ literal: "Tables" }, { field: "value[].id" }] });
  invalid({ ...rule, parts: [{ literal: "Tables" }, { field: "response:value[].id", optional: "yes" }] });
  invalid({ ...rule, parts: [{ literal: "Tables", field: "response:value[].id" }, "body:name"] });
  invalid({ ...rule, separator: "" });
  invalid({ ...rule, when: { member: "body:target.oneLake.path" } });
  invalid({ ...rule, when: { member: "body:target.oneLake.path", resolved_by: "tables" } });
  invalid({ ...rule, record: { source, identity_from: "itemId" } });
  invalid({ ...rule, record: { source: { ...source, scope: "everyone" }, identity_from: "path_parameters:itemId" } });
});

test("default parts are told apart by their form", () => {
  const [literal, field] = rule.parts;
  assert.equal(isLiteralPart(literal), true);
  assert.equal(isFieldPart(field), true);
  assert.equal(isLiteralPart("body:name") || isFieldPart("body:name"), false);
});
