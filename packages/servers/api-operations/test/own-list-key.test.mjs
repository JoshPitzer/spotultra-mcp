import assert from "node:assert/strict";
import test from "node:test";
import { buildPlan, parsePlanRequest } from "../dist/src/planning/index.js";
import { ownSource } from "../dist/src/planning/identity-inputs.js";
import { recordIdentity, recordNaming } from "../dist/src/runs/match.js";
import { readFile } from "node:fs/promises";

const texts = JSON.parse(await readFile(new URL("../config/runs/texts.json", import.meta.url), "utf8"));
import { planningCorpus } from "./fixtures/chains/planning-corpus.mjs";

const goal = { operations: ["power-bi/160"] };
const answers = { "g1/path_parameters:groupId": { match: { name: "ABC" } }, "g1/list": { set: { where: { name: "Sales" } } } };
const records = "response:value[]";
const member = (field) => records + "." + field;

async function plannedSource(stated) {
  const corpus = planningCorpus();
  const datasets = corpus.valueSource("power-bi/160");
  datasets.document = structuredClone(datasets.document);
  Object.assign(datasets.document.lists[0], stated);
  const plan = await buildPlan(corpus, parsePlanRequest({ goal, answers }));
  const { key, identity, name, match_on, label } = plan.steps.find((step) => step.key === "g1").own[0].source;
  return { key, identity, name, match_on, label, records };
}

test("a list that states no key, name or match_on keeps the first shown member as its name, the id member as its key and no match_on", async () => {
  assert.deepEqual(await plannedSource({}), { records, key: [member("id")], identity: member("id"), name: member("name"), match_on: [], label: null });
});

test("a read goal's own list takes the key, name and match_on its list states", async () => {
  const stated = { key: [member("path"), member("name")], name: member("configuredBy"), match_on: [member("configuredBy"), member("name")] };
  assert.deepEqual(await plannedSource(stated), { ...stated, records, identity: member("path"), label: null });
});

test("a list with no key takes no member of its records as their identity, and is labelled, when nothing else names a record, by its name or else its first shown member", async () => {
  assert.deepEqual(await plannedSource({ key: null, name: member("configuredBy"), match_on: [] }), { records, key: null, identity: records, name: member("configuredBy"), match_on: [], label: member("configuredBy") });
  assert.deepEqual(await plannedSource({ key: null, name: null, match_on: [member("name")] }), { records, key: null, identity: records, name: null, match_on: [member("name")], label: member("name") });
  const source = await plannedSource({ key: null, name: null, match_on: [] });
  assert.equal(source.label, member("name"));
  assert.equal(recordIdentity({ id: "ds-1", name: "Sales" }, source), null);
  assert.equal(recordNaming({ id: "ds-1", name: "Sales" }, source, []).name, "Sales");
});

test("a list with no key, no name and nothing shown identifies and labels a record by nothing it holds", () => {
  const list = { records, scope: "caller", paging: { by: "none" }, show: [], conditions: [], key: null, name: null, match_on: [] };
  const source = ownSource("power-bi/160", "/v1.0/myorg/groups/{groupId}/datasets", list);
  assert.deepEqual([source.key, source.name, source.label, source.identity], [null, null, null, records]);
  assert.equal(recordIdentity({ id: "ds-1", name: "Sales" }, source), null);
  assert.deepEqual(recordNaming({ id: "ds-1", name: "Sales" }, source, []), { name: texts.unnamed, member: records, unnamed: false });
});
