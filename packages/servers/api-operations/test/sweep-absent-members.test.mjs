import assert from "node:assert/strict";
import test from "node:test";
import { operationHandlers } from "../dist/src/server/operations.js";
import { corpusRuntime, json, signal } from "./support/corpus.mjs";
import { answered } from "./support/driver.mjs";
import { allLists, consumersOf, contractOf, guid, liveOperations, shortMember, valueSourceOf } from "./support/generate.mjs";
import { fakeService, routeFor } from "./support/service.mjs";

const plainKey = (records) => records.replace(/^response:/u, "").replace(/\[\]$/u, "");
const textCondition = (list) => list.conditions.find((entry) => entry.compare === "value" && entry.basis === undefined && !/[.[]/u.test(shortMember(list.records, entry.member)));

function withoutMember(state) {
  const generated = fakeService();
  return async (url, init) => {
    const reply = await generated(url, init);
    if (routeFor(init.method, url)?.id !== state.operation) return reply;
    if (state.refuse !== undefined && decodeURIComponent(new URL(url).pathname).includes(state.refuse)) return json({ errorCode: "OperationNotSupportedForItem", message: "The operation is not supported for this item." }, 400);
    const body = await reply.json();
    if (Array.isArray(body?.[state.key])) body[state.key] = body[state.key].map(({ [state.member]: _dropped, ...kept }) => kept);
    return json(body, reply.status);
  };
}

function notReturned(run, member, label) {
  assert.deepEqual([run.status, run.stop?.reason], ["stopped", "member_not_returned"], `${label}: ${JSON.stringify(run.stop).slice(0, 300)}`);
  assert.match(run.stop.detail, new RegExp(`returns no ${member.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")} in any of the \\d+ records read`, "u"), label);
  assert.doesNotMatch(run.stop.detail, /satisfy|no record matches/iu, label);
  assert.deepEqual(run.stop.facts.members_not_returned, [member], label);
}

test("a read whose condition is on a member the list returns for no record says the list does not return it, for every list that takes a text condition on its own records", async (t) => {
  const state = {};
  const api = await corpusRuntime(t, withoutMember(state));
  let proven = 0;
  for (const id of liveOperations) {
    const list = contractOf(id).method === "GET" && (valueSourceOf(id).lists ?? []).length === 1 ? valueSourceOf(id).lists[0] : undefined;
    const condition = list === undefined ? undefined : textCondition(list);
    if (condition === undefined || plainKey(list.records).includes(".")) continue;
    const member = shortMember(list.records, condition.member);
    Object.assign(state, { operation: undefined });
    let made;
    try { made = await answered(api, [id], { set: false, preset: { "g1/list": { from: "person", said: "which have Wanted", set: { where: { [member]: "Wanted" } } } } }); } catch { continue; }
    if (made.refusal !== undefined || !made.plan.runnable) continue;
    const start = { plan_sha256: made.plan.plan_sha256, goal: made.goal, answers: made.answers };
    const held = await operationHandlers.operation_run(api, start, signal);
    if (held.status !== "completed" || held.result?.total !== 0) continue;
    assert.ok(held.notes.some((note) => /satisfy the stated conditions/u.test(note)), id);
    Object.assign(state, { operation: id, key: plainKey(list.records), member });
    notReturned(await operationHandlers.operation_run(api, start, signal), member, id);
    proven += 1;
  }
  t.diagnostic(`${proven} lists proven`);
  assert.ok(proven >= 100, `${proven} proven`);
});

test("a set whose condition is on a member the list returns for no record never says that no record satisfies it, for the lists that fill a write's input", async (t) => {
  const state = {};
  const api = await corpusRuntime(t, withoutMember(state));
  let proven = 0;
  const seen = new Set();
  for (const { operation, list } of allLists()) {
    const condition = textCondition(list);
    if (condition === undefined || plainKey(list.records).includes(".") || seen.has(operation)) continue;
    const consumer = consumersOf(operation, list.records).find((candidate) => api.catalog.entry(candidate.operation).effect === "write");
    if (consumer === undefined) continue;
    const member = shortMember(list.records, condition.member);
    const ref = `g1/${consumer.member}`;
    Object.assign(state, { operation: undefined });
    let made;
    try { made = await answered(api, [consumer.operation], { preset: { [ref]: { from: "person", said: `every one whose ${member} is Wanted`, set: { where: { [member]: "Wanted" } } } } }); } catch { continue; }
    if (made.refusal !== undefined || !made.plan.runnable) continue;
    const start = { plan_sha256: made.plan.plan_sha256, goal: made.goal, answers: made.answers };
    const held = await operationHandlers.operation_run(api, start, signal);
    if (held.stop?.reason !== "empty_set") continue;
    seen.add(operation);
    Object.assign(state, { operation, key: plainKey(list.records), member });
    notReturned(await operationHandlers.operation_run(api, start, signal), member, `${operation} -> ${consumer.operation}`);
    proven += 1;
  }
  t.diagnostic(`${proven} lists proven`);
  assert.ok(proven >= 30, `${proven} proven`);
});

test("a condition on a child list whose member no child record returns says so, whether the set takes the parents that have such a record or those that have none", async (t) => {
  const state = {};
  const api = await corpusRuntime(t, withoutMember(state));
  let proven = 0;
  const tried = [];
  for (const { operation, list } of allLists()) {
    if (proven >= 25) break;
    for (const condition of list.conditions) {
      if (condition.compare !== "child_list") continue;
      const child = (valueSourceOf(condition.child.operation).lists ?? []).find((entry) => entry.records === condition.child.records);
      const inner = child === undefined ? undefined : textCondition(child);
      const consumer = consumersOf(operation, list.records).find((candidate) => api.catalog.entry(candidate.operation).effect === "write");
      if (inner === undefined || consumer === undefined || plainKey(child.records).includes(".")) continue;
      const member = shortMember(child.records, inner.member);
      const ref = `g1/${consumer.member}`;
      let done = 0;
      for (const where of [{ [condition.child.operation]: { where: { [member]: "Wanted" } } }, { [condition.child.operation]: { none: { [member]: "Wanted" } } }]) {
        Object.assign(state, { operation: undefined });
        let made;
        try { made = await answered(api, [consumer.operation], { preset: { [ref]: { from: "person", said: `every one whose ${JSON.stringify(where)}`, set: { where } } } }); } catch (error) { tried.push(`${operation} ${error.code} ${error.message.slice(0, 260)}`); continue; }
        if (made.refusal !== undefined || !made.plan.runnable) { tried.push(`${operation} not runnable ${made.refusal?.code ?? ""}`); continue; }
        Object.assign(state, { operation: condition.child.operation, key: plainKey(child.records), member });
        const run = await operationHandlers.operation_run(api, { plan_sha256: made.plan.plan_sha256, goal: made.goal, answers: made.answers }, signal);
        notReturned(run, member, `${operation} -> ${condition.child.operation} ${JSON.stringify(where)}`);
        done += 1;
      }
      if (done === 2) { proven += 1; break; }
    }
  }
  t.diagnostic(`${proven} child lists proven`);
  assert.ok(proven >= 10, `${proven} proven: ${tried.slice(0, 6).join("; ")}`);
});

test("a child list the service refuses for one parent stops the run naming that parent and the list", async (t) => {
  const state = {};
  const api = await corpusRuntime(t, withoutMember(state));
  let proven = 0;
  for (const { operation, list } of allLists()) {
    if (proven >= 25) break;
    for (const condition of list.conditions) {
      if (condition.compare !== "child_list") continue;
      const child = (valueSourceOf(condition.child.operation).lists ?? []).find((entry) => entry.records === condition.child.records);
      const inner = child === undefined ? undefined : textCondition(child);
      const consumer = consumersOf(operation, list.records).find((candidate) => api.catalog.entry(candidate.operation).effect === "write");
      if (inner === undefined || consumer === undefined) continue;
      const member = shortMember(child.records, inner.member);
      Object.assign(state, { operation: undefined, refuse: undefined });
      let made;
      try { made = await answered(api, [consumer.operation], { preset: { [`g1/${consumer.member}`]: { from: "person", said: "every one that has a record with Wanted", set: { where: { [condition.child.operation]: { where: { [member]: "Wanted" } } } } } } }); } catch { continue; }
      if (made.refusal !== undefined || !made.plan.runnable) continue;
      Object.assign(state, { operation: condition.child.operation, key: "no such key", member, refuse: guid(2) });
      const run = await operationHandlers.operation_run(api, { plan_sha256: made.plan.plan_sha256, goal: made.goal, answers: made.answers }, signal);
      Object.assign(state, { refuse: undefined });
      if (run.stop?.facts?.parent === undefined) continue;
      assert.equal(run.status, "stopped", `${operation}: ${JSON.stringify(run.stop).slice(0, 200)}`);
      assert.equal(run.stop.facts.parent.id, guid(2), operation);
      assert.equal(typeof run.stop.facts.list, "string");
      assert.ok(run.stop.detail.includes(run.stop.facts.list) && run.stop.detail.includes(String(run.stop.facts.parent.name)) && run.stop.detail.includes(guid(2)), `${operation}: ${run.stop.detail}`);
      assert.match(run.stop.detail, /OperationNotSupportedForItem|400/u, operation);
      proven += 1;
      break;
    }
  }
  t.diagnostic(`${proven} child lists proven`);
  assert.ok(proven >= 10, `${proven} proven`);
});
