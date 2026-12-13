import assert from "node:assert/strict";
import test from "node:test";
import { shapeViolations } from "../dist/src/sources/shape.js";

const source = (context) => ({
  operation: "onelake/64", collection: "/tables", scope: "caller", records: "response:tables[]", identity: "response:tables[].name", name: "response:tables[].name",
  match_on: ["response:tables[].name", "response:tables[].schema_name"], paging: { by: "none" }, context,
});
const searched = { input: "query_parameters:schema_name", from_match: "response:tables[].schema_name", when_absent: "search-each" };
const valid = (value) => assert.deepEqual(shapeViolations(value, "identity_source", 10), [], JSON.stringify(value));
const invalid = (value) => assert.notDeepEqual(shapeViolations(value, "identity_source", 10), [], JSON.stringify(value));

test("a from_match binding may search each record of its supplier input's list when the match does not state the member", () => {
  valid(source([searched]));
  valid(source([{ ...searched, when_absent: "resolve-independently" }]));
});

test("search-each stands only on a from_match binding, as the corpus refuses with when_absent_search_each_invalid", () => {
  invalid(source([{ input: "query_parameters:schema_name", from: "path_parameters:schema", when_absent: "search-each" }]));
  invalid(source([{ input: "query_parameters:schema_name", when_absent: "search-each" }]));
  invalid(source([{ ...searched, when_absent: "search-all" }]));
});

test("first_value stands only beside search-each, as a non-empty text, as the corpus refuses with search_each_first_invalid", () => {
  valid(source([{ ...searched, first_value: "dbo" }]));
  invalid(source([{ ...searched, first_value: "" }]));
  invalid(source([{ ...searched, when_absent: "resolve-independently", first_value: "dbo" }]));
  invalid(source([{ input: "query_parameters:schema_name", from: "path_parameters:schema", first_value: "dbo" }]));
  invalid(source([{ ...searched, first_value: 1 }]));
});
