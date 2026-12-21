import assert from "node:assert/strict";
import test from "node:test";
import { shapeViolations } from "../dist/src/sources/shape.js";

const source = {
  operation: "onelake/64", collection: "/tables", scope: "caller", records: "response:tables[]", identity: "response:tables[].name", name: "response:tables[].name",
  match_on: ["response:tables[].name"], paging: { by: "none" },
};
const part = { member: "response:tables[].storage_location", url_path_from: 2, url_scheme: "https" };
const composed = { parts: ["response:tables[].schema_name", "response:tables[].name"], separator: "/" };
const person = (lookup) => ({ member: "body:target.path", required: true, kind: "person", basis: "rule:test", lookup });
const gap = (lookup) => ({ member: "body:principal.id", required: true, kind: "gap", gap: "external:microsoft-entra", basis: "rule:test", lookup });
const valid = (value, shape) => assert.deepEqual(shapeViolations(value, shape, 10), [], JSON.stringify(value));
const invalid = (value, shape) => assert.notDeepEqual(shapeViolations(value, shape, 10), [], JSON.stringify(value));

test("an identity source may take its value from part of a URL member, but not together with a composed value", () => {
  valid({ ...source, identity_part: part }, "identity_source");
  valid({ ...source, composed }, "identity_source");
  invalid({ ...source, composed, identity_part: part }, "identity_source");
  invalid({ ...source, identity_part: { ...part, url_path_from: "2" } }, "identity_source");
  invalid({ ...source, identity_part: { member: part.member, url_path_from: 2 } }, "identity_source");
});

test("a person's lookup is a single source or any_of several, and a gap's lookup is keyed by a sibling member, as the corpus checks", () => {
  valid(person({ source }), "member");
  valid(gap({ by: "body:principal.type", sources: { User: source } }), "member");
  invalid(gap({ source }), "member");
  invalid(person({ by: "body:kind", sources: { Table: source } }), "member");
  invalid(person({ source, by: "body:kind", sources: { Table: source } }), "member");
  invalid(person({ by: "body:kind" }), "member");
  invalid(person({}), "member");
});

test("an identity part is a URL part with a lower-case scheme or a plain path, each from segment 1 on", () => {
  valid({ ...source, identity_part: { member: part.member, path_from: 1 } }, "identity_source");
  invalid({ ...source, identity_part: { ...part, url_path_from: 0 } }, "identity_source");
  invalid({ ...source, identity_part: { member: part.member, path_from: 0 } }, "identity_source");
  invalid({ ...source, identity_part: { ...part, path_from: 1 } }, "identity_source");
  invalid({ ...source, identity_part: { member: part.member, path_from: -1 } }, "identity_source");
  invalid({ ...source, identity_part: { ...part, url_path_from: -1 } }, "identity_source");
  invalid({ ...source, identity_part: { ...part, url_scheme: "HTTPS" } }, "identity_source");
});

test("either identity part form may match a trailing run of its segments, never beside a composed value", () => {
  const path = { member: part.member, path_from: 1 };
  valid({ ...source, identity_part: { ...part, match_tail: true } }, "identity_source");
  valid({ ...source, identity_part: { ...path, match_tail: false } }, "identity_source");
  invalid({ ...source, identity_part: { ...path, match_tail: "yes" } }, "identity_source");
  invalid({ ...source, identity_part: { ...part, match_tail: 1 } }, "identity_source");
  invalid({ ...source, composed, identity_part: { ...path, match_tail: true } }, "identity_source");
});

test("a person lookup may hold any_of several sources", () => {
  valid(person({ any_of: [source, { ...source, operation: "onelake/72", records: "response:paths[]", identity: "response:paths[].name", name: "response:paths[].name", match_on: ["response:paths[].name"] }] }), "member");
  invalid(person({ any_of: [] }), "member");
  invalid(person({ any_of: [source] }), "member");
  invalid(person({ any_of: [source], source }), "member");
});

test("a source context binds from a member, with a suffix, from the person's match, or from a condition", () => {
  valid({ ...source, context: [{ input: "query_parameters:directory", from: "body:itemId", suffix: "/Files", when_absent: "branch-required" }] }, "identity_source");
  valid({ ...source, context: [{ input: "query_parameters:schema_name", from_match: "response:tables[].schema_name", when_absent: "resolve-independently" }] }, "identity_source");
  valid({ ...source, context: [{ input: "path_parameters:workspace", from_condition: "response:value[].target.oneLake.workspaceId" }] }, "identity_source");
  invalid({ ...source, context: [{ input: "query_parameters:directory", value: "x", suffix: "/Files" }] }, "identity_source");
  invalid({ ...source, context: [{ input: "query_parameters:schema_name", from_match: "response:tables[].schema_name" }] }, "identity_source");
  invalid({ ...source, context: [{ input: "query_parameters:directory", from: "body:itemId", suffix: "" }] }, "identity_source");
});

test("a member may be joined from other inputs, and a value condition may carry a source lookup", () => {
  valid({ member: "body:members[].sourcePath", required: false, kind: "from_inputs", source: { parts: ["path_parameters:workspaceId", "path_parameters:itemId"], separator: "/" }, basis: "rule:test", if_omitted: { documented: false, basis: "rule:test" } }, "member");
  invalid({ member: "body:members[].sourcePath", required: false, kind: "from_inputs", source: { parts: ["path_parameters:workspaceId"], separator: "/" }, basis: "rule:test", if_omitted: { documented: false, basis: "rule:test" } }, "member");
  invalid({ member: "body:members[].sourcePath", required: false, kind: "from_inputs", source: { parts: ["path_parameters:workspaceId", "path_parameters:itemId"], separator: "" }, basis: "rule:test", if_omitted: { documented: false, basis: "rule:test" } }, "member");
  valid({ member: "body:members[].sourcePath", required: false, kind: "from_inputs", source: { parts: ["path_parameters:workspaceId", "path_parameters:itemId"], separator: " " }, basis: "rule:test", if_omitted: { documented: false, basis: "rule:test" } }, "member");
  valid({ member: "response:value[].target.oneLake.path", compare: "value", applied: "after-reading", lookup: { source } }, "condition_value");
});

test("a first-page-only list names its next-page token", () => {
  valid({ ...source, paging: { by: "first-page-only", next: "response:next_page_token" } }, "identity_source");
  invalid({ ...source, paging: { by: "first-page-only" } }, "identity_source");
});

test("a continuation token may be read from a response header", () => {
  valid({ ...source, paging: { by: "continuation", token: "header:x-ms-continuation", token_query_parameter: "continuation" } }, "identity_source");
  invalid({ ...source, paging: { by: "continuation", token: "query:x", token_query_parameter: "continuation" } }, "identity_source");
});
