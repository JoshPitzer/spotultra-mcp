import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { buildPlan, parsePlanRequest } from "../dist/src/planning/index.js";
import { recordMembersFor } from "../dist/src/planning/identity-inputs.js";
import { satisfies } from "../dist/src/runs/match.js";
import { planningCorpus } from "./fixtures/chains/planning-corpus.mjs";

const errors = JSON.parse(await readFile(new URL("../config/planning/errors.json", import.meta.url), "utf8"));
const operation = "power-bi/160";
const collection = "/v1.0/myorg/groups/{groupId}/datasets";
const records = "response:value[]";
const member = (field) => records + "." + field;
const group = { "g1/path_parameters:groupId": { match: { name: "ABC" } } };

function ownKey(field) {
  return {
    member: member(field), compare: "identity",
    resource: {
      operation, collection, scope: "caller", records, identity: member(field), name: member("name"), match_on: [member("name")], paging: { by: "none" },
      context: [{ input: "path_parameters:groupId", from: "path_parameters:groupId" }], basis: "rule:list-key",
    },
    applied: "after-reading", basis: "rule:list-key",
  };
}

function datasets(change) {
  const corpus = planningCorpus();
  const source = corpus.valueSource(operation);
  source.document = structuredClone(source.document);
  change(source.document.lists[0]);
  return { corpus, list: source.document.lists[0] };
}

async function planned(change, where) {
  const { corpus } = datasets(change);
  const plan = await buildPlan(corpus, parsePlanRequest({ goal: { operations: [operation] }, answers: { ...group, "g1/list": { set: { where } } } }));
  return plan.steps.find((step) => step.key === "g1").own[0].where;
}

const keyedById = (list) => { list.conditions.unshift(ownKey("id")); };
const keyedByObjectId = (list) => {
  list.key = [member("objectId")];
  list.conditions = [ownKey("objectId"), ...list.conditions.filter((condition) => condition.child === undefined)];
};

test("a list keyed by id takes a condition on id beside its child lists read by the same member", async () => {
  const where = await planned(keyedById, { id: { any_of: ["ds-1", "ds-2"] } });
  assert.deepEqual(where.map((condition) => [condition.member, condition.compare, condition.ref, condition.alternatives.of.map((entry) => entry.value)]), [[member("id"), "identity", "g1/list/where:id", ["ds-1", "ds-2"]]]);
  assert.ok(satisfies({ id: "ds-2", name: "Sales" }, records, where, new Map()));
  assert.ok(!satisfies({ id: "ds-3", name: "Sales" }, records, where, new Map()));
});

test("on a list keyed under another name, id and the key member's own name state the same condition", async () => {
  const aliased = await planned(keyedByObjectId, { id: "df-1" });
  assert.deepEqual(aliased, await planned(keyedByObjectId, { objectId: "df-1" }));
  assert.deepEqual(aliased.map((condition) => [condition.member, condition.ref, condition.value]), [[member("objectId"), "g1/list/where:objectId", "df-1"]]);
  assert.ok(satisfies({ objectId: "df-1" }, records, aliased, new Map()));
  assert.ok(!satisfies({ objectId: "df-2", id: "df-1" }, records, aliased, new Map()));
});

test("id and the key member's own name stated together are refused", async () => {
  await assert.rejects(planned(keyedByObjectId, { id: "df-1", objectId: "df-1" }), (error) => error.message.includes(errors.reasons.where_expression));
});

test("a condition named id wins over the alias", async () => {
  const where = await planned((list) => {
    keyedByObjectId(list);
    list.conditions.push({ member: member("id"), compare: "value", applied: "after-reading" });
  }, { id: "plain" });
  assert.deepEqual(where.map((condition) => [condition.member, condition.compare]), [[member("id"), "value"]]);
});

test("id names nothing on a list with no key, a key of several members, or no condition on its key member", async () => {
  const refused = (change) => assert.rejects(planned(change, { id: "ds-1" }), (error) => error.message.includes(errors.reasons.where_members));
  await refused(() => {});
  await refused((list) => { keyedByObjectId(list); list.key = null; });
  await refused((list) => { keyedByObjectId(list); list.key = [member("objectId"), member("name")]; });
  await refused((list) => { list.key = [member("objectId")]; });
});

test("a list's condition on its own key is not a member another input's record is taken from", () => {
  const { list } = datasets((entry) => {
    keyedById(entry);
    entry.conditions.push({ ...ownKey("id"), member: member("parentId"), basis: "rule:identity-name-owner" });
  });
  const source = ownKey("id").resource;
  assert.deepEqual(recordMembersFor(source, list, source), [member("parentId")]);
});
