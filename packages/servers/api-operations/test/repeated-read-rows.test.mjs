import assert from "node:assert/strict";
import test from "node:test";
import { corpusRuntime, json, signal } from "./support/corpus.mjs";
import { contractOf, guid, valueSourceOf } from "./support/generate.mjs";
import { fakeService } from "./support/service.mjs";
import { itemRows, settledRun, tableRows } from "./support/runs.mjs";
import limits from "../config/runs/limits.json" with { type: "json" };

const child = "fabric/410";
const parentMember = "path_parameters:workspaceId";
const parentList = valueSourceOf(child).members.find((member) => member.member === parentMember).source;
const parentPath = contractOf(parentList.operation).path;
const childTail = contractOf(child).path.split("/").at(-1);
const count = limits.max_names + 12;
const ids = Array.from({ length: count }, (_, index) => guid(index + 1));

function service(holding) {
  const generated = fakeService();
  return async (url, init) => {
    const path = decodeURIComponent(new URL(url).pathname);
    if (path.endsWith(parentPath)) return json({ value: ids.map((id, index) => ({ id, displayName: `Parent ${index + 1}`, type: "Workspace" })) });
    const parent = ids.find((id) => path.endsWith(`/${id}/${childTail}`));
    if (parent === undefined) return generated(url, init);
    return json({ value: holding.includes(ids.indexOf(parent)) ? [{ id: guid(900 + ids.indexOf(parent)), displayName: `Child of ${ids.indexOf(parent) + 1}`, workspaceId: parent }] : [] });
  };
}

const request = { goal: { operations: [child] }, answers: { [`g1/${parentMember}`]: { set: "all" } } };

test("a read over more parents than the reply lists rows for gives a row to each parent that returned records, wherever it stands in the list, and none to a parent that returned nothing", async (t) => {
  const holding = [0, count - 1];
  const api = await corpusRuntime(t, service(holding));
  const run = await settledRun(api, request, signal);
  assert.deepEqual([run.status, run.item_count, run.counts.records], ["completed", count, { completed: count }]);
  assert.deepEqual(itemRows(run).map((item) => [item.id, item.total, item.records.length]), holding.map((index) => [ids[index], 1, 1]));
  assert.deepEqual(run.result, { step: "g1", total: 2, read_for: count, records_listed: 2, without_records: ids.map((_, index) => `Parent ${index + 1}`).filter((_, index) => !holding.includes(index)).slice(0, limits.max_names), without_records_total: count - holding.length });
  const every = await settledRun(api, { run_id: run.run_id, read: { items: true, limit: limits.read_max_limit } }, signal);
  assert.equal(every.total, count, "every parent, with or without records, is still read back by name");
});

test("a read where more parents returned records than the reply lists rows for counts as listed only the records in its rows and says how to read the rest", async (t) => {
  const holding = ids.map((_, index) => index);
  const api = await corpusRuntime(t, service(holding));
  const run = await settledRun(api, { ...request, max_items: limits.read_max_limit }, signal);
  const rows = itemRows(run);
  assert.equal(rows.length, limits.max_names);
  assert.deepEqual([run.result.total, run.result.records_listed], [count, limits.max_names]);
  assert.match(run.result.rest, new RegExp(`First ${limits.max_names} of ${count} records.*"offset":${limits.max_names}`, "u"));
  const rest = await settledRun(api, { run_id: run.run_id, read: { step: "g1", offset: limits.max_names } }, signal);
  assert.deepEqual([rest.total, rest.records.length, rest.records[0].parent.id], [count, count - limits.max_names, ids[limits.max_names]]);
  assert.ok(tableRows(run.items, "id").every((item) => item.records.length === 1));
});
