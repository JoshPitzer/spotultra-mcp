import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { buildPlan, parsePlanRequest } from "../dist/src/planning/index.js";
import { satisfies } from "../dist/src/runs/match.js";
import { planningCorpus } from "./fixtures/chains/planning-corpus.mjs";

const errors = JSON.parse(await readFile(new URL("../config/planning/errors.json", import.meta.url), "utf8"));
const operation = "power-bi/160";
const records = "response:value[]";
const member = (field) => records + "." + field;
const group = { "g1/path_parameters:groupId": { match: { name: "ABC" } } };
const paging = { by: "none" };
const ownKey = {
  member: member("id"), compare: "identity",
  resource: {
    operation, collection: "/v1.0/myorg/groups/{groupId}/datasets", scope: "caller", records, identity: member("id"), name: member("name"), match_on: [member("name")], paging,
    context: [{ input: "path_parameters:groupId", from: "path_parameters:groupId" }], basis: "rule:list-key",
  },
  applied: "after-reading", basis: "rule:list-key",
};
const other = {
  member: member("gatewayId"), compare: "identity",
  resource: { operation: "power-bi/13", collection: "/v1.0/myorg/groups", scope: "caller", records, identity: member("id"), name: member("name"), match_on: [member("name")], paging, basis: "rule:identity-name-owner" },
  applied: "after-reading",
};
const external = { member: member("ownerId"), compare: "identity", resource: { gap: "external:microsoft-entra", basis: "ruling:TEST-OWNER" }, applied: "after-reading" };

async function planned(where) {
  const corpus = planningCorpus();
  const source = corpus.valueSource(operation);
  source.document = structuredClone(source.document);
  source.document.lists[0].conditions.unshift(ownKey, other, external);
  const plan = await buildPlan(corpus, parsePlanRequest({ goal: { operations: [operation] }, answers: { ...group, "g1/list": { set: { where } } } }));
  return plan.steps.find((step) => step.key === "g1").own[0].where;
}

const holds = (where, record) => satisfies(record, records, where, new Map());

for (const [name, field] of [["a list's own key", "id"], ["another resource's ID", "gatewayId"], ["an ID no list supplies", "ownerId"]]) {
  test(`a whole number stated for ${name} is the same condition as its text, and selects the record whether its identifier is text or a number`, async () => {
    const number = await planned({ [field]: 7 });
    assert.deepEqual(number, await planned({ [field]: "7" }));
    assert.deepEqual(number.map((condition) => [condition.member, condition.value]), [[member(field), "7"]]);
    for (const where of [number, await planned({ [field]: { any_of: [7, "8"] } })]) {
      assert.ok(holds(where, { [field]: "7" }));
      assert.ok(holds(where, { [field]: 7 }));
      assert.ok(!holds(where, { [field]: "70" }));
      assert.ok(!holds(where, { [field]: 70 }));
      assert.ok(!holds(where, {}));
    }
    const excluded = await planned({ [field]: { none_of: [7] } });
    assert.ok(!holds(excluded, { [field]: 7 }));
    assert.ok(!holds(excluded, { [field]: "7" }));
    assert.ok(holds(excluded, { [field]: 8 }));
  });
}

test("a number that is not a whole number held exactly is refused as an ID", async () => {
  for (const field of ["id", "gatewayId"]) {
    for (const value of [1.5, 2 ** 53, -(2 ** 53)]) {
      await assert.rejects(planned({ [field]: value }), (error) => error.message.includes(errors.reasons.identity_forms), `${field} ${value}`);
      await assert.rejects(planned({ [field]: { any_of: ["7", value] } }), (error) => error.message.includes(errors.reasons.identity_forms), `${field} any_of ${value}`);
    }
  }
});
