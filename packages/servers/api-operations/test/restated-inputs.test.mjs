import assert from "node:assert/strict";
import test from "node:test";
import { corpusRuntime, json, signal } from "./support/corpus.mjs";
import { answered } from "./support/driver.mjs";
import { contractOf, guid, liveOperations, shortMember, valueSourceOf } from "./support/generate.mjs";
import { fakeService } from "./support/service.mjs";
import { itemRows, settledRun } from "./support/runs.mjs";

const parents = [guid(1), guid(2)];
const elsewhere = guid(9);
const plainKey = (records) => records.replace(/^response:/u, "").replace(/\[\]$/u, "");

function restating() {
  const found = [];
  for (const id of liveOperations) {
    const source = valueSourceOf(id);
    const list = (source.lists ?? []).length === 1 ? source.lists[0] : undefined;
    const contract = contractOf(id);
    if (contract.method !== "GET" || list === undefined || plainKey(list.records).includes(".")) continue;
    const over = source.members.filter((member) => member.kind === "identity" && member.required && member.member.startsWith("path_parameters:"));
    const restated = (list.restates ?? []).find((entry) => entry.input === over[0]?.member && !/[.[]/u.test(shortMember(list.records, entry.member)));
    if (over.length !== 1 || restated === undefined) continue;
    const route = new RegExp(`^${contract.path.split(/(\{[^}]+\})/u).map((piece) => /^\{/u.test(piece) ? "[^/]+" : piece.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")).join("")}$`, "u");
    found.push({ id, list, route, parent: `g1/${over[0].member}`, short: shortMember(list.records, restated.member) });
  }
  return found;
}

function service(state) {
  const generated = fakeService();
  return async (url, init) => {
    const reply = await generated(url, init);
    const path = decodeURIComponent(new URL(url).pathname);
    if (state.entry === undefined || !state.entry.route.test(path)) return reply;
    const body = await reply.json();
    const key = plainKey(state.entry.list.records);
    const parent = parents.find((candidate) => path.includes(candidate));
    if (Array.isArray(body?.[key])) body[key] = body[key].map((record, index) => ({ ...record, [state.entry.short]: state.differs && index === 0 ? elsewhere : parent }));
    return json(body, reply.status);
  };
}

async function planned(api, entry, answer) {
  try {
    const made = await answered(api, [entry.id], { set: false, preset: { [entry.parent]: answer } });
    return made.refusal !== undefined || !made.plan.runnable ? undefined : made;
  } catch { return undefined; }
}

test("a record member the corpus declares as restating the parent input is left out of each parent's records, stays where the record holds another value, and is returned when selected, for every such list read over a set", async (t) => {
  const state = {};
  const api = await corpusRuntime(t, service(state));
  let proven = 0;
  for (const entry of restating()) {
    Object.assign(state, { entry, differs: false });
    const made = await planned(api, entry, { set: "all" });
    if (made === undefined) continue;
    const whole = await settledRun(api, { goal: made.goal, answers: made.answers }, signal);
    if (whole.status !== "completed" || itemRows(whole)[0]?.records === undefined) continue;
    const items = itemRows(whole);
    assert.deepEqual(items.map((item) => item.id), parents, entry.id);
    assert.deepEqual(items.map((item) => item.records.length), [2, 2], entry.id);
    assert.ok(items.every((item) => item.records.every((record) => !Object.hasOwn(record, entry.short) && Object.keys(record).length > 0)), `${entry.id}: ${entry.short} is stated once, as the parent id`);
    const page = await settledRun(api, { run_id: whole.run_id, read: { step: "g1" } }, signal);
    assert.ok(page.records.every((held) => parents.includes(held.parent.id) && !Object.hasOwn(held.record, entry.short)), `${entry.id}: a page of records states the parent beside each record`);
    const chosen = await settledRun(api, { goal: made.goal, answers: made.answers, select: [entry.short] }, signal);
    assert.deepEqual(itemRows(chosen).map((item) => item.records.map((record) => record[entry.short])), parents.map((parent) => [parent, parent]), `${entry.id}: a selected member is returned`);
    state.differs = true;
    const other = await settledRun(api, { goal: made.goal, answers: made.answers }, signal);
    assert.deepEqual(itemRows(other).map((item) => item.records.map((record) => record[entry.short])), [[elsewhere, undefined], [elsewhere, undefined]], `${entry.id}: a value that is not the parent's is kept`);
    proven += 1;
  }
  t.diagnostic(`${proven} lists proven`);
  assert.ok(proven >= 30, `${proven} proven`);
});

test("a record member that restates an ID the request gave is left out of the records of a single read, for every such list", async (t) => {
  const state = {};
  const api = await corpusRuntime(t, service(state));
  let proven = 0;
  for (const entry of restating()) {
    Object.assign(state, { entry, differs: false });
    const made = await planned(api, entry, { id: parents[0] });
    if (made === undefined) continue;
    const run = await settledRun(api, { goal: made.goal, answers: made.answers }, signal);
    if (run.status !== "completed" || !Array.isArray(run.result?.records)) continue;
    assert.equal(run.result.records.length, 2, entry.id);
    assert.ok(run.result.records.every((record) => !Object.hasOwn(record, entry.short)), `${entry.id}: ${JSON.stringify(run.result.records[0])}`);
    state.differs = true;
    const other = await settledRun(api, { goal: made.goal, answers: made.answers }, signal);
    assert.deepEqual(other.result.records.map((record) => record[entry.short]), [elsewhere, undefined], entry.id);
    proven += 1;
  }
  t.diagnostic(`${proven} lists proven`);
  assert.ok(proven >= 30, `${proven} proven`);
});
