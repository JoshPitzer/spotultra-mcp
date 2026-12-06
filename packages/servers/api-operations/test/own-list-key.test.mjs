import assert from "node:assert/strict";
import test from "node:test";
import { buildPlan, parsePlanRequest } from "../dist/src/planning/index.js";
import { ownSource } from "../dist/src/planning/build.js";
import { recordIdentity } from "../dist/src/runs/match.js";
import { planningCorpus } from "./fixtures/chains.mjs";

const goal = { operations: ["power-bi/160"] };
const answers = { "g1/path_parameters:groupId": { match: { name: "ABC" } }, "g1/list": { set: { where: { name: "Sales" } } } };
const member = (field) => "response:value[]." + field;

async function plannedSource(stated) {
  const corpus = planningCorpus();
  const datasets = corpus.valueSource("power-bi/160");
  datasets.document = structuredClone(datasets.document);
  Object.assign(datasets.document.lists[0], stated);
  const plan = await buildPlan(corpus, parsePlanRequest({ goal, answers }));
  const { key, identity, name, match_on } = plan.steps.find((step) => step.key === "g1").own.source;
  return { key, identity, name, match_on };
}

test("a list that states no key, name or match_on keeps the first shown member as its name, the id member as its key and no match_on", async () => {
  assert.deepEqual(await plannedSource({}), { key: [member("id")], identity: member("id"), name: member("name"), match_on: [] });
});

test("a read goal's own list takes the key, name and match_on its list states", async () => {
  const stated = { key: [member("path"), member("name")], name: member("configuredBy"), match_on: [member("configuredBy"), member("name")] };
  assert.deepEqual(await plannedSource(stated), { ...stated, identity: member("path") });
});

test("a list with no key identifies no record and is labelled, when nothing else names a record, by its name or else its first shown member", async () => {
  assert.deepEqual(await plannedSource({ key: null, name: member("configuredBy"), match_on: [] }), { key: null, identity: member("configuredBy"), name: member("configuredBy"), match_on: [] });
  assert.deepEqual(await plannedSource({ key: null, name: null, match_on: [member("name")] }), { key: null, identity: member("name"), name: null, match_on: [member("name")] });
});

test("a list with no key, no name and nothing shown identifies and labels a record by nothing it holds", () => {
  const list = { records: "response:value[]", scope: "caller", paging: { by: "none" }, show: [], conditions: [], key: null, name: null, match_on: [] };
  const source = ownSource("power-bi/160", "/v1.0/myorg/groups/{groupId}/datasets", list);
  assert.deepEqual([source.key, source.name], [null, null]);
  assert.equal(recordIdentity({ id: "ds-1", name: "Sales" }, source), null);
});
