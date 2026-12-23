import assert from "node:assert/strict";
import { readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { executionConfig } from "@spotultra/server-core";
import { context, errors, view } from "./support/config.mjs";
import { csv, harness, texts } from "./support/harness.mjs";

const regions = ["East", "West", "North East"];
const numbered = (count) => `Region,Total\n${Array.from({ length: count }, (_, index) => `${regions[index % 3]},${index}`).join("\n")}\n`;

test("a page, a choice of columns and a filter are read from the saved result, with no second send", async (t) => {
  const { run, read, calls, home } = await harness(t, { answer: () => csv(numbered(250)) });
  const first = await run("sql", "SELECT Region, Total FROM T");
  const { result, rows, ...facts } = first;
  assert.match(result, /^[a-f0-9]{64}$/u);
  assert.equal(rows.length, view.default_rows);
  assert.deepEqual(facts, { columns: ["Region", "Total"], total: 250, next_offset: 100 });
  const last = await read(result, { offset: 200 });
  assert.deepEqual([last.rows.length, last.rows[0], "next_offset" in last], [50, ["North East", "200"], false]);
  const filtered = await read(result, { where: [{ column: "Region", contains: "EAST" }, { column: "Total", equals: "2" }], select: ["Total"] });
  assert.deepEqual(filtered, { result, columns: ["Total"], rows: [["2"]], total: 250, matched: 1 });
  const paged = await read(result, { where: [{ column: "Region", equals: "West" }], limit: 2, offset: 2 });
  assert.deepEqual([paged.rows, paged.matched, paged.next_offset], [[["West", "7"], ["West", "10"]], 83, 4]);
  assert.deepEqual((await read(result, { where: [{ column: "Total", equals: 2 }] })).rows, []);
  assert.equal(calls.length, 1);
  const saved = JSON.parse(await readFile(join(home, "query/sql/1", view.file_name), "utf8"));
  assert.deepEqual([saved.columns, saved.rows.length], [["Region", "Total"], 250]);
});

test("a view of the first reply that fails keeps the result, so the statement need not run again", async (t) => {
  const { run, read, calls } = await harness(t, { answer: () => csv(numbered(3)) });
  const failure = await run("sql", "DELETE FROM T", { select: ["Missing"] }).then(() => assert.fail(), (error) => error);
  assert.equal(failure.code, errors.column_unknown.code);
  assert.deepEqual(failure.details, { columns: ["Region", "Total"] });
  assert.equal((await read(failure.beside.result)).total, 3);
  assert.equal(calls.length, 1);
});

test("columns of the same name are all returned, and a filter on the name accepts any of them", async (t) => {
  const { run } = await harness(t, { answer: () => csv("id,id,x\n1,2,a\n2,3,b\n4,5,c\n") });
  const reply = await run("sql", "SELECT", { select: ["id"], where: [{ column: "id", equals: "2" }] });
  assert.deepEqual([reply.columns, reply.rows], [["id", "id"], [["1", "2"], ["2", "3"]]]);
});

test("several tables are listed and read one at a time, with their types", async (t) => {
  const table = (name, rows) => ({ columns: [{ name, type: "Int64" }], rows });
  const { run, read } = await harness(t, { answer: () => texts({ executionResult: { tables: [table("a", [[1]]), table("b", [[2], [3]])] } }) });
  const first = await run("dax", "EVALUATE A EVALUATE B");
  const tables = { columns: ["table", "total"], rows: [[1, 1], [2, 2]] };
  assert.deepEqual(first, { result: first.result, columns: ["a"], types: ["Int64"], rows: [[1]], total: 1, tables });
  assert.deepEqual(await read(first.result, { table: 2 }), { result: first.result, columns: ["b"], types: ["Int64"], rows: [[2], [3]], total: 2, tables });
  await assert.rejects(read(first.result, { table: 3 }), { code: errors.table_unknown.code, message: "The result has no table 3.", details: { tables: 2 } });
});

test("the list of tables marks each one that may be cut, and has no mark when none is", async (t) => {
  const table = (count) => ({ columns: [{ name: "a", type: "Int64" }], rows: Array.from({ length: count }, (_, index) => [index]) });
  let counts = [1, 1000, 2];
  const { run } = await harness(t, { answer: () => texts({ executionResult: { tables: counts.map(table) } }) });
  const reply = await run("dax", "EVALUATE A EVALUATE B EVALUATE C");
  assert.equal("may_be_cut" in reply, false);
  assert.deepEqual(reply.tables, { columns: ["table", "total", "may_be_cut"], rows: [[1, 1, null], [2, 1000, true], [3, 2, null]] });
  counts = [1, 999];
  assert.deepEqual((await run("dax", "EVALUATE A EVALUATE B")).tables, { columns: ["table", "total"], rows: [[1, 1], [2, 999]] });
});

test("another account's result, an unknown one and one whose file is gone are refused", async (t) => {
  const { run, read, home } = await harness(t);
  const { result } = await run("sql", "SELECT 1 AS n");
  const unknown = { code: errors.result_unknown.code };
  await assert.rejects(read(result, {}, { ...context, account_id: "another" }), unknown);
  await assert.rejects(read("0".repeat(64)), unknown);
  await rm(join(home, "query/sql"), { recursive: true });
  await assert.rejects(read(result), { code: errors.result_unread.code });
});

test("a result above the size from which files are streamed is read the same way", async (t) => {
  const count = 7000;
  const { run, read, home } = await harness(t, { answer: () => csv(`n,text\n${Array.from({ length: count }, (_, index) => `${index},${"x".repeat(10000)}`).join("\n")}\n`) });
  const first = await run("sql", "SELECT", { limit: 1 });
  assert.ok((await stat(join(home, "query/sql/1", view.file_name))).size > executionConfig.downloads.stream_json_after_bytes);
  assert.deepEqual([first.total, first.next_offset], [count, 1]);
  const last = await read(first.result, { offset: count - 1, select: ["n"] });
  assert.deepEqual([last.rows, "next_offset" in last], [[[String(count - 1)]], false]);
  assert.deepEqual((await read(first.result, { where: [{ column: "n", equals: "1234" }], select: ["n"] })).matched, 1);
});

test("a statement without a result set replies with empty columns and rows only", async (t) => {
  const { run } = await harness(t, { answer: () => texts("Done.") });
  assert.deepEqual(await run("sql", "UPDATE T SET x = 1"), { columns: [], rows: [] });
});
