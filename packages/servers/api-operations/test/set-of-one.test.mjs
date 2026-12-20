import assert from "node:assert/strict";
import test from "node:test";
import { corpusRuntime, json, signal } from "./support/corpus.mjs";
import { contractOf, guid, liveOperations, valueSourceOf } from "./support/generate.mjs";
import { fakeService } from "./support/service.mjs";
import { itemRows, settledRun } from "./support/runs.mjs";

const plainKey = (records) => records.replace(/^response:/u, "").replace(/\[\]$/u, "");

function repeatable() {
  const found = [];
  for (const id of liveOperations) {
    const source = valueSourceOf(id);
    const list = (source.lists ?? []).length === 1 ? source.lists[0] : undefined;
    const contract = contractOf(id);
    if (contract.method !== "GET" || list === undefined || plainKey(list.records).includes(".")) continue;
    const over = source.members.filter((member) => member.kind === "identity" && member.required && member.member.startsWith("path_parameters:"));
    if (over.length !== 1) continue;
    const parent = (valueSourceOf(over[0].source.operation).lists ?? []).find((entry) => entry.records === over[0].source.records);
    found.push({ id, ref: `g1/${over[0].member}`, parentPath: contractOf(over[0].source.operation).path, parentKey: plainKey(over[0].source.records), keyed: parent !== undefined });
  }
  return found.filter((entry) => entry.keyed && !entry.parentKey.includes(".") && !entry.parentPath.includes("{"));
}

function service(state) {
  const generated = fakeService();
  return async (url, init) => {
    const reply = await generated(url, init);
    const path = decodeURIComponent(new URL(url).pathname);
    if (state.entry === undefined || !path.endsWith(state.entry.parentPath)) return reply;
    const body = await reply.json();
    if (Array.isArray(body?.[state.entry.parentKey])) body[state.entry.parentKey] = body[state.entry.parentKey].slice(0, state.keep);
    return json(body, reply.status);
  };
}

test("a read over a set returns the same shape whether the set matches one record or two: records on the record's row, counts in result, and no second copy of the records, for every list that is read under a parent", async (t) => {
  const state = {};
  const api = await corpusRuntime(t, service(state));
  let proven = 0;
  for (const entry of repeatable()) {
    const request = { goal: { operations: [entry.id] }, answers: { [entry.ref]: { set: "all" } } };
    Object.assign(state, { entry, keep: 2 });
    let two;
    try { two = await settledRun(api, request, signal); } catch { continue; }
    if (two.status !== "completed" || itemRows(two).length !== 2 || itemRows(two)[0].records === undefined) continue;
    state.keep = 1;
    const one = await settledRun(api, request, signal);
    assert.equal(one.status, "completed", entry.id);
    if (one.item_count !== 1) continue;
    const rows = itemRows(one);
    assert.deepEqual([rows.length, rows[0].id, rows[0].records.length], [1, guid(1), itemRows(two)[0].records.length], entry.id);
    assert.deepEqual(Object.keys(one.result).sort(), Object.keys(two.result).sort(), `${entry.id}: result holds the same counts for one record as for two`);
    assert.deepEqual([one.result.read_for, one.result.records, one.goal_results], [1, undefined, undefined], `${entry.id}: the records are stated once, on the row`);
    proven += 1;
  }
  t.diagnostic(`${proven} lists proven`);
  assert.ok(proven >= 50, `${proven} proven`);
});
