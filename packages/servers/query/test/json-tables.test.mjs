import assert from "node:assert/strict";
import test from "node:test";
import { ResultUnread, StatementRejected } from "../dist/src/shared/errors.js";
import { readTables, serviceErrorText } from "../dist/src/tables/read.js";
import { formats } from "./support/corpus.mjs";
import { kustoReply, kustoTable } from "./support/kusto.mjs";

const [dax] = formats.dax;
const [management, query] = formats.kql;
const block = (value) => [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }];
const daxTable = (columns, rows) => ({ columns: columns.map(([name, type]) => ({ name, type })), rows });
const one = daxTable([["a", "Int64"], ["b", "String"]], [[1, "x"]]);

test("a DAX reply gives each EVALUATE its table, with types, BLANK as null and empty text as text", () => {
  const two = daxTable([["c", "Int64"], ["d", "String"], ["f", "Boolean"]], [[null, "", true]]);
  assert.deepEqual(readTables(block({ executionResult: { tables: [one, two] }, semanticModel: {} }), dax), [
    { columns: ["a", "b"], types: ["Int64", "String"], rows: [[1, "x"]], may_be_cut: false },
    { columns: ["c", "d", "f"], types: ["Int64", "String", "Boolean"], rows: [[null, "", true]], may_be_cut: false },
  ]);
});

test("a table at the row limit may be cut, and one below it is not", () => {
  const rows = [[1, "x"], [2, "y"]];
  const reply = block({ executionResult: { tables: [daxTable([["a", "Int64"], ["b", "String"]], rows), one] } });
  assert.deepEqual(readTables(reply, dax, 2).map((table) => table.may_be_cut), [true, false]);
});

test("a DAX error is its message, from the member the binding names or as plain text", () => {
  const failure = JSON.stringify({ Answer: "long", Status: "error", Error: { Code: "DaxExecutionError", Message: "Cannot be determined." } });
  assert.equal(serviceErrorText(block(failure), dax), "Cannot be determined.");
  assert.equal(serviceErrorText(block("Something failed"), dax), "Something failed");
  assert.throws(() => readTables(block(failure), dax), (error) => error instanceof StatementRejected && error.message === "Cannot be determined.");
});

test("a Kusto query returns the tables its contents table calls results, and cells keep their JSON types", () => {
  const first = kustoTable(["x", "y"], ["long", "dynamic"], [[1, { k: 1 }], [null, ""]]);
  const second = kustoTable(["z"], ["bool"], [[true]]);
  assert.deepEqual(readTables(kustoReply(first, second), query), [
    { columns: ["x", "y"], types: ["long", "dynamic"], rows: [[1, { k: 1 }], [null, ""]], may_be_cut: false },
    { columns: ["z"], types: ["bool"], rows: [[true]], may_be_cut: false },
  ]);
});

test("a piped management command returns only the tables its contents table calls results", () => {
  const counted = kustoTable(["Count"], ["long"], [[3]]);
  assert.deepEqual(readTables(kustoReply(counted), management), [{ columns: ["Count"], types: ["long"], rows: [[3]], may_be_cut: false }]);
});

test("a management command without a contents table returns every table", () => {
  assert.deepEqual(readTables({ Tables: [kustoTable(["TableName"], ["string"], [])] }, management), [{ columns: ["TableName"], types: ["string"], rows: [], may_be_cut: false }]);
});

test("an exception is an error with its first line and no rows, whether at the top or among the rows", () => {
  const exceptions = ["Query execution has exceeded the allowed limits (80DA0003): 1 records.\r\nServer trace", "second"];
  const rejected = (error) => error instanceof StatementRejected && error.message === "Query execution has exceeded the allowed limits (80DA0003): 1 records.";
  const cut = kustoTable(["x"], ["long"], [[1], { Exceptions: exceptions }]);
  for (const format of [query, management]) {
    assert.throws(() => readTables({ Exceptions: exceptions, Tables: [cut] }, format), rejected);
    assert.throws(() => readTables({ Tables: [cut] }, format), rejected);
  }
});

test("an empty exceptions list is no failure", () => {
  assert.deepEqual(readTables({ Exceptions: [], Tables: [kustoTable(["x"], ["long"], [[1]])] }, management)[0].rows, [[1]]);
});

test("a reply in another form is unread, never an empty result", () => {
  const unread = (error) => error instanceof ResultUnread;
  for (const value of [{}, { Tables: {} }, { Tables: [{}] }, { Tables: [kustoTable(["Ordinal", "Kind"], ["long", "string"], [[5, "QueryResult"]])] }, { Tables: [kustoTable(["x"], ["long"], [[1, 2]])] }]) assert.throws(() => readTables(value, query), unread, JSON.stringify(value));
  assert.throws(() => readTables([], dax), unread);
});
