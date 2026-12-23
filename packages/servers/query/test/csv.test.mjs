import assert from "node:assert/strict";
import test from "node:test";
import { csvRecords, csvTables } from "../dist/src/tables/csv.js";
import { ResultUnread } from "../dist/src/shared/errors.js";
import { formats } from "./support/corpus.mjs";

const [format] = formats.sql;
const content = (text) => [{ type: "resource", resource: { uri: "fabric://result.csv", text } }, { type: "text", text: "Query returned 1 rows." }];

test("quotes, commas and line breaks inside a quoted cell belong to it", () => {
  assert.deepEqual(csvRecords('n,a,b,c\n1,,,"x,""y"""\n2,"line one\r\nline two","","""\n"'), [["n", "a", "b", "c"], ["1", "", "", 'x,"y"'], ["2", "line one\r\nline two", "", '"\n']]);
});

test("every line ending separates records, and the last one adds none", () => {
  for (const end of ["\n", "\r\n", "\r"]) {
    assert.deepEqual(csvRecords(["a,b", "1,2"].join(end)), [["a", "b"], ["1", "2"]]);
    assert.deepEqual(csvRecords(["a,b", "1,", ""].join(end)), [["a", "b"], ["1", ""]]);
    assert.deepEqual(csvRecords(["a", "1", "", ""].join(end)), [["a"], ["1"], [""]]);
  }
});

test("a very long quoted cell is read", () => {
  const long = '""'.repeat(200000);
  assert.equal(csvRecords(`a\n"${long}"`)[1][0].length, 200000);
  const many = csvRecords(`a\n"${'x""'.repeat(8000000)}",b\n`);
  assert.deepEqual([many[1][0].length, many[1][1]], [16000000, "b"]);
});

test("cells are text without types, and NULL and empty text are the same", () => {
  assert.deepEqual(csvTables(content("n,a,b\n1,,\"\"\n"), format), [{ columns: ["n", "a", "b"], rows: [["1", "", ""]], may_be_cut: false }]);
});

test("a result without rows keeps its header, and a statement without a result set has no table", () => {
  assert.deepEqual(csvTables(content("n,c\n"), format), [{ columns: ["n", "c"], rows: [], may_be_cut: false }]);
  for (const text of ["", "\n", "\r\n", "\r"]) assert.deepEqual(csvTables(content(text), format), [], JSON.stringify(text));
  assert.deepEqual(csvTables([{ type: "text", text: "Done." }], format), []);
});

test("a column without a name keeps its rows, an empty one included", () => {
  assert.deepEqual(csvTables(content("\r\n1\r\n"), format), [{ columns: [""], rows: [["1"]], may_be_cut: false }]);
  assert.deepEqual(csvTables(content("\r\n\r\n"), format), [{ columns: [""], rows: [[""]], may_be_cut: false }]);
});

test("a malformed result is refused, never shown in part", () => {
  for (const text of ['a\n"open', 'a\n"x"y', "a,b\n1", "a\n1,2"]) assert.throws(() => csvTables(content(text), format), (error) => error instanceof ResultUnread, text);
  assert.throws(() => csvTables([{ type: "resource", resource: { blob: "AA==" } }], format), (error) => error instanceof ResultUnread);
});
