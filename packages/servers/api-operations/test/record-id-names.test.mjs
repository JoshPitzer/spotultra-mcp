import assert from "node:assert/strict";
import test from "node:test";
import { buildPlan, parsePlanRequest } from "../dist/src/planning/index.js";
import { satisfies } from "../dist/src/runs/match.js";
import { corpusRuntime, json, signal } from "./support/corpus.mjs";
import { answered } from "./support/driver.mjs";
import { contractOf, guid, liveOperations, setDotted, shortMember, valueSourceOf } from "./support/generate.mjs";
import { settledRun } from "./support/runs.mjs";
import { fakeService } from "./support/service.mjs";

const cases = (name) => [name, name.toUpperCase(), name.toLowerCase()];
const reads = (id) => contractOf(id).method === "GET" || contractOf(id).effect === "read";
const lists = liveOperations.filter(reads).flatMap((id) => (valueSourceOf(id).lists ?? []).map((list) => ({ id, list })));
const ownId = (list) => list.own_id ?? (list.key?.length === 1 ? list.key : []);

function refOf(id, list) {
  return valueSourceOf(id).lists.length === 1 ? "g1/list" : `g1/list:${list.records.slice("response:".length, -"[]".length)}`;
}

function holding(list, member, value) {
  const record = {};
  setDotted(record, shortMember(list.records, member), value);
  return record;
}

async function conditionsOf(api, id, list, where) {
  const request = { goal: { operations: [id] }, answers: { [refOf(id, list)]: { set: { where } } } };
  return (await buildPlan(api.planning, parsePlanRequest(request))).steps.find((step) => step.key === "g1").own[0].where;
}

test("on every list that says which member is its record's own ID, id and the member's own name select the same record in any letter case", async (t) => {
  const api = await corpusRuntime(t, fakeService());
  const seen = { lists: 0, stated: 0, several: 0 };
  for (const { id, list } of lists) {
    const members = ownId(list);
    if (members.length === 0) continue;
    const synonyms = list.key === null || members.length === 1;
    for (const member of members) {
      const value = guid(7);
      for (const name of [...cases("id"), ...(synonyms ? members : [member]).flatMap((entry) => cases(shortMember(list.records, entry)))]) {
        const where = await conditionsOf(api, id, list, { [name]: value });
        assert.ok(satisfies(holding(list, member, value), list.records, where, new Map()), `${id} ${name}: selects by ${member}`);
        assert.ok(!satisfies(holding(list, member, guid(8)), list.records, where, new Map()), `${id} ${name}: ${member} differs`);
        seen.stated += 1;
      }
    }
    seen.lists += 1;
    if (members.length > 1) seen.several += 1;
  }
  t.diagnostic(JSON.stringify(seen));
  assert.ok(seen.lists >= 200 && seen.several >= 4, JSON.stringify(seen));
});

test("an excluded ID and an absent one hold for every member that carries the record's ID", async (t) => {
  const api = await corpusRuntime(t, fakeService());
  for (const { id, list } of lists.filter((entry) => entry.list.key === null && ownId(entry.list).length > 1)) {
    const [first, second] = ownId(list);
    const excluded = await conditionsOf(api, id, list, { id: { none_of: [guid(7)] } });
    for (const member of [first, second]) assert.ok(!satisfies(holding(list, member, guid(7)), list.records, excluded, new Map()), `${id} ${member}`);
    assert.ok(satisfies(holding(list, first, guid(8)), list.records, excluded, new Map()), id);
    const absent = await conditionsOf(api, id, list, { id: { absent: true } });
    assert.ok(!satisfies(holding(list, second, guid(8)), list.records, absent, new Map()) && satisfies({}, list.records, absent, new Map()), id);
  }
});

test("every condition of every list is named in any letter case", async (t) => {
  const api = await corpusRuntime(t, fakeService());
  let named = 0;
  for (const { id, list } of lists) {
    const condition = list.conditions.find((entry) => entry.compare === "value" && entry.basis === undefined);
    if (condition === undefined) continue;
    const short = shortMember(list.records, condition.member);
    const [exact, upper, lower] = await Promise.all(cases(short).map((name) => conditionsOf(api, id, list, { [name]: "Wanted" })));
    assert.deepEqual([upper, lower], [exact, exact], `${id} ${short}`);
    named += 1;
  }
  assert.ok(named >= 200, String(named));
});

test("a refresh is found by its number or its request ID under either name, and an unknown ID finds none without a stop", async (t) => {
  const history = "power-bi/110";
  const entries = [{ id: 41, requestId: guid(1), status: "Completed" }, { requestId: guid(2), status: "Failed" }];
  const api = await corpusRuntime(t, fakeService([], { answer: (call, route) => route?.id === history ? json({ value: entries }) : undefined }));
  const plain = await answered(api, [history], { set: false });
  const found = async (where, value = entries) => {
    entries.splice(0, entries.length, ...value);
    const run = await settledRun(api, { goal: plain.goal, answers: { ...plain.answers, "g1/list": { set: { where } } } }, signal);
    assert.equal(run.status, "completed", JSON.stringify(run.error));
    return run.result.records.map((record) => record.status);
  };
  const all = [...entries];
  for (const where of [{ id: 41 }, { ID: "41" }, { requestId: 41 }, { id: guid(1) }, { REQUESTID: guid(1).toUpperCase() }]) assert.deepEqual(await found(where, all), ["Completed"], JSON.stringify(where));
  assert.deepEqual(await found({ id: guid(9) }, [all[1]]), []);
});

test("a record is matched by a member named in any letter case", async (t) => {
  const api = await corpusRuntime(t, fakeService());
  const match = async (name) => (await buildPlan(api.planning, parsePlanRequest({ goal: { operations: ["fabric/567"] }, answers: { "g1/path_parameters:workspaceId": { match: { [name]: "Sales" } } } }))).inputs.find((input) => input.ref === "g1/path_parameters:workspaceId").binding.match;
  assert.deepEqual(await match("DISPLAYNAME"), await match("displayName"));
});
