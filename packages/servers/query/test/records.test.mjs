import assert from "node:assert/strict";
import test from "node:test";
import { ResultUnread, ServiceFailure } from "../dist/src/shared/errors.js";
import { readTables } from "../dist/src/tables/read.js";
import { formats } from "./support/corpus.mjs";

const format = formats.dax.at(-1);
const reply = (result) => ({ results: [result] });
const rows = [{ "[a]": 1, "DimDate[Year]": null }, { "DimDate[Year]": "2026", "[a]": true }];

test("row objects become one table whose columns are their keys, as Microsoft writes them, without types", () => {
  assert.deepEqual(readTables(reply({ tables: [{ rows }] }), format), [{ columns: ["[a]", "DimDate[Year]"], rows: [[1, null], [true, "2026"]], may_be_cut: false }]);
  assert.deepEqual(readTables(reply({ tables: [{ rows: [] }] }), format), [{ columns: [], rows: [], may_be_cut: false }]);
});

test("the code the corpus names for a cut keeps the rows and marks the table", () => {
  assert.deepEqual(readTables(reply({ tables: [{ rows: [{ "[a]": 1 }] }], error: { code: "DaxRowCountNotSupported", message: "More than 100000 rows." } }), format), [{ columns: ["[a]"], rows: [[1]], may_be_cut: true }]);
});

test("any other error, wherever it stands, is a failure without rows", () => {
  const error = { code: "DaxResultsetCountNotSupported", message: "Only 1 result set is supported." };
  const cut = { code: "DaxRowCountNotSupported" };
  const tables = [{ rows }];
  for (const [document, holder] of [
    [{ ...reply({ tables, error }) }, { tables, error }],
    [reply({ tables: [{ rows, error }] }), { rows, error }],
    [reply({ tables: [{ rows, error: cut }] }), { rows, error: cut }],
    [{ ...reply({ tables }), error }, { ...reply({ tables }), error }],
    [{ error }, { error }],
  ]) assert.throws(() => readTables(document, format), (failure) => failure instanceof ServiceFailure && assert.deepEqual(failure.body, holder) === undefined);
});

test("a reply in another form is unread, never an empty result", () => {
  for (const document of [{}, { results: {} }, { results: [] }, reply({}), reply({ tables: [] }), reply({ tables: [{}] }), reply({ tables: [{ rows: [[1]] }] }), reply({ tables: [{ rows: [{ a: 1 }, { b: 1 }] }] }), reply({ tables: [{ rows: [{ a: 1 }, { a: 1, b: 2 }] }] })]) {
    assert.throws(() => readTables(document, format), (error) => error instanceof ResultUnread, JSON.stringify(document));
  }
});
