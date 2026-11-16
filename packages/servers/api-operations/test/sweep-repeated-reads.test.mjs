import assert from "node:assert/strict";
import test from "node:test";
import { operationHandlers } from "../dist/src/server/operations.js";
import { corpusRuntime, json, signal } from "./support/corpus.mjs";
import { answered } from "./support/driver.mjs";
import { contractOf, guid, liveOperations, shortMember, valueSourceOf } from "./support/generate.mjs";
import { fakeService } from "./support/service.mjs";

const wanted = "Wanted Text";
const parents = [guid(1), guid(2)];
const plainKey = (records) => records.replace(/^response:/u, "").replace(/\[\]$/u, "");

function repeatable() {
  const found = [];
  for (const id of liveOperations) {
    const source = valueSourceOf(id);
    const list = (source.lists ?? []).length === 1 ? source.lists[0] : undefined;
    if (contractOf(id).method !== "GET" || list === undefined || plainKey(list.records).includes(".")) continue;
    const over = source.members.filter((member) => member.kind === "identity" && member.required && member.member.startsWith("path_parameters:"));
    const condition = list.conditions.find((entry) => entry.compare === "value" && entry.basis === undefined && !/[.[]/u.test(shortMember(list.records, entry.member)));
    if (over.length !== 1) continue;
    const contract = contractOf(id);
    const route = new RegExp(`^${contract.path.split(/(\{[^}]+\})/u).map((piece) => /^\{/u.test(piece) ? "[^/]+" : piece.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")).join("")}$`, "u");
    found.push({ id, list, route, parent: `g1/${over[0].member}`, short: condition === undefined ? undefined : shortMember(list.records, condition.member) });
  }
  return found;
}

function service(state) {
  const generated = fakeService();
  return async (url, init) => {
    const reply = await generated(url, init);
    const path = decodeURIComponent(new URL(url).pathname);
    if (state.entry === undefined || !state.entry.route.test(path)) return reply;
    state.reads.push(path);
    const body = await reply.json();
    const key = plainKey(state.entry.list.records);
    const parent = parents.find((candidate) => path.includes(candidate));
    if (state.entry.short !== undefined && Array.isArray(body?.[key])) body[key] = body[key].map((record, index) => ({ ...record, [state.entry.short]: state.matching.includes(parent) && index === 0 ? wanted : `other ${index}` }));
    return json(body, reply.status);
  };
}

const everyParent = { from: "person", said: "every one of them", set: "all" };

test("a read with a condition on its own records, repeated over a set, reads every parent before it concludes: none, only the last, only the first and every parent matching, for every such list of the corpus", async (t) => {
  const state = { reads: [], matching: [] };
  const api = await corpusRuntime(t, service(state));
  let proven = 0;
  const unplanned = [];
  for (const entry of repeatable().filter((candidate) => candidate.short !== undefined)) {
    state.entry = entry;
    let made;
    try { made = await answered(api, [entry.id], { set: false, preset: { [entry.parent]: everyParent, "g1/list": { from: "person", said: `which have ${wanted}`, set: { where: { [entry.short]: wanted } } } } }); }
    catch (error) { unplanned.push(`${entry.id} ${error.code}`); continue; }
    if (made.refusal !== undefined || !made.plan.runnable) { unplanned.push(entry.id); continue; }
    const run = async (matching) => {
      Object.assign(state, { matching, reads: [] });
      return operationHandlers.operation_run(api, { plan_sha256: made.plan.plan_sha256, goal: made.goal, answers: made.answers }, signal);
    };
    const none = await run([]);
    if (none.stop?.reason === "compose_refused") { unplanned.push(`${entry.id} compose`); continue; }
    assert.deepEqual([none.status, none.stop, state.reads.length], ["completed", undefined, 2], entry.id);
    assert.deepEqual([none.result.total, none.result.read_for], [0, 2], entry.id);
    assert.ok(none.notes.some((note) => /^No records of .* satisfy the stated conditions\./u.test(note) && /other 0/u.test(note)), `${entry.id} notes the values the parents hold: ${JSON.stringify(none.notes)}`);
    assert.doesNotMatch(JSON.stringify([none.items, none.notes]), /\bsent\b|not_sent|stopped/iu, `${entry.id}: a read that finds nothing says nothing about sending or stopping`);
    assert.deepEqual(none.items.map((item) => item.outcomes.g1), ["completed", "completed"], `${entry.id}: every parent was read`);
    for (const [matching, totals] of [[[parents[1]], [0, 1]], [[parents[0]], [1, 0]], [parents, [1, 1]]]) {
      const found = await run(matching);
      assert.deepEqual([found.status, found.stop, state.reads.length], ["completed", undefined, 2], `${entry.id} ${matching.length} matching: ${JSON.stringify(found.stop)}`);
      assert.deepEqual(found.items.map((item) => item.reads[0].total), totals, entry.id);
      assert.deepEqual(found.items.map((item) => item.reads[0].records_read), [2, 2], entry.id);
      assert.ok(found.items.every((item) => item.reads[0].records.every((record) => record[entry.short] === wanted)), entry.id);
      assert.deepEqual([found.result.total, found.result.read_for], [matching.length, 2], entry.id);
      assert.equal(found.conditions_read_as.length, 1, entry.id);
      const goal = found.steps.find((step) => step.step === "g1");
      assert.deepEqual([goal.records_read, goal.selected], [4, matching.length], entry.id);
      const page = await operationHandlers.operation_run(api, { run_id: found.run_id, read: { step: "g1" } }, signal);
      assert.equal(page.total, matching.length, entry.id);
      assert.deepEqual(page.records.map((held) => held.parent.id), matching, `${entry.id}: each record is under the parent it was read for`);
    }
    proven += 1;
  }
  t.diagnostic(`${proven} lists proven; not planned: ${unplanned.length}`);
  assert.ok(proven >= 100, `${proven} proven; not planned: ${unplanned.slice(0, 10).join(", ")}`);
});

test("a read repeated over a set returns each parent's records and total, the total over all, and how to read the rest, for every list that is read under a parent", async (t) => {
  const state = { reads: [], matching: [] };
  const api = await corpusRuntime(t, service(state));
  let proven = 0;
  for (const entry of repeatable()) {
    state.entry = { ...entry, short: undefined };
    let made;
    try { made = await answered(api, [entry.id], { set: false, preset: { [entry.parent]: everyParent } }); }
    catch { continue; }
    if (made.refusal !== undefined || !made.plan.runnable) continue;
    state.reads = [];
    const whole = await operationHandlers.operation_run(api, { plan_sha256: made.plan.plan_sha256, goal: made.goal, answers: made.answers }, signal);
    if (whole.status !== "completed" || whole.items?.[0]?.reads === undefined) continue;
    assert.equal(state.reads.length, 2, entry.id);
    assert.deepEqual(whole.items.map((item) => [item.reads[0].total, item.reads[0].records.length, item.reads[0].list_complete]), [[2, 2, true], [2, 2, true]], entry.id);
    assert.deepEqual(whole.result, { step: "g1", total: 4, read_for: 2, records_listed: 4 }, entry.id);
    const cut = await operationHandlers.operation_run(api, { plan_sha256: made.plan.plan_sha256, goal: made.goal, answers: made.answers, max_items: 3 }, signal);
    assert.deepEqual(cut.items.map((item) => [item.reads[0].total, item.reads[0].records.length, item.reads[0].records_listed]), [[2, 2, undefined], [2, 1, 1]], entry.id);
    assert.deepEqual([cut.result.total, cut.result.records_listed], [4, 3], entry.id);
    assert.match(cut.result.rest, /first 3 of 4 records.*"step": "g1", "offset": 3/u, entry.id);
    const rest = await operationHandlers.operation_run(api, { run_id: cut.run_id, read: { step: "g1", offset: 3 } }, signal);
    assert.deepEqual([rest.total, rest.records.length, rest.records[0].parent.id], [4, 1, parents[1]], entry.id);
    assert.equal(typeof rest.records_say, "string");
    proven += 1;
  }
  t.diagnostic(`${proven} lists proven`);
  assert.ok(proven >= 100, `${proven} proven`);
});

test("a read repeated over a set whose own condition no parent meets ends completed with a total of 0 and a note of what the parent list holds, and reads no child list", async (t) => {
  const state = { reads: [], matching: [] };
  const api = await corpusRuntime(t, service(state));
  let proven = 0;
  for (const entry of repeatable()) {
    const member = valueSourceOf(entry.id).members.find((candidate) => `g1/${candidate.member}` === entry.parent);
    const parentList = (valueSourceOf(member.source.operation).lists ?? []).find((list) => list.records === member.source.records);
    const condition = parentList?.conditions.find((candidate) => candidate.compare === "value" && candidate.basis === undefined && !/[.[]/u.test(shortMember(parentList.records, candidate.member)));
    if (condition === undefined) continue;
    const short = shortMember(parentList.records, condition.member);
    state.entry = { ...entry, short: undefined };
    let made;
    try { made = await answered(api, [entry.id], { set: false, preset: { [entry.parent]: { from: "person", said: "every one named zzyzx nothing has this", set: { where: { [short]: "zzyzx nothing has this" } } } } }); }
    catch { continue; }
    if (made.refusal !== undefined || !made.plan.runnable) continue;
    state.reads = [];
    const run = await operationHandlers.operation_run(api, { plan_sha256: made.plan.plan_sha256, goal: made.goal, answers: made.answers }, signal);
    if (run.stop?.reason === "compose_refused") continue;
    assert.deepEqual([run.status, run.stop, state.reads.length], ["completed", undefined, 0], `${entry.id}: ${JSON.stringify(run.stop)}`);
    assert.deepEqual(run.result, { total: 0, read_for: 0, records_listed: 0 }, entry.id);
    assert.ok(run.notes.some((note) => /^No records of .* satisfy the stated conditions\./u.test(note) && note.includes(short)), `${entry.id}: ${JSON.stringify(run.notes)}`);
    assert.doesNotMatch(JSON.stringify(run.notes), /\bsent\b/iu, entry.id);
    proven += 1;
  }
  t.diagnostic(`${proven} lists proven`);
  assert.ok(proven >= 60, `${proven} proven`);
});
