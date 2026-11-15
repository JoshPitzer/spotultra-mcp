import assert from "node:assert/strict";
import test from "node:test";
import { buildPlan, parsePlanRequest, planView } from "../dist/src/planning/index.js";
import { loadGaps } from "../dist/src/sources/index.js";
import { operationHandlers } from "../dist/src/server/operations.js";
import { planningCorpus } from "./fixtures/chains.mjs";

const file = "capability-gaps.json";
const live = [{ id: "fabric/71", retired: false }, { id: "fabric/70", retired: false }, { id: "fabric/72", retired: false }, { id: "fabric/99", retired: true }];

function reader(document) {
  return async (path) => {
    if (path !== file || document === undefined) throw Object.assign(new Error("missing"), { code: "ENOENT" });
    return typeof document === "string" ? document : JSON.stringify(document);
  };
}

function gapsDocument(overrides = {}) {
  return {
    schema_version: "1.0", document: "capability-gaps",
    gaps: [{
      id: "connection-sharing-test", capability: "Give a person access to one connection.",
      phrases: ["share connection", "connection permission", "share lakehouse", "direct access"],
      statement: "Not offered through the public API in this test.",
      evidence: [{ source: "https://learn.microsoft.com/example", says: "A page that says so." }],
      nearest: [{ operation: "fabric/72", gives: "Reads one connection." }],
      not: [{ operation: "fabric/71", is: "Deletes a connection; it shares nothing." }],
      ...overrides,
    }],
  };
}

test("the gaps file is optional, and a gap matches when every word of one phrase, in any common form, is in the text", async () => {
  const absent = await loadGaps(reader(undefined), live);
  assert.equal(absent.status, "absent");
  assert.deepEqual(absent.match("share connection"), []);
  const gaps = await loadGaps(reader(gapsDocument()), live);
  assert.equal(gaps.status, "available");
  assert.equal(gaps.count, 1);
  assert.deepEqual(gaps.match("Please SHARE the Sales connection with Ann").map((gap) => gap.id), ["connection-sharing-test"]);
  assert.deepEqual(gaps.match("list my connections"), []);
  for (const wording of ["sharing a lakehouse with a user", "I shared the Sales lakehouse with Ann", "who shares this lakehouse", "give her direct access"]) assert.equal(gaps.match(wording).length, 1, wording);
  for (const wording of ["accessing it directly", "the lakehouse is shared", "share it now and later look at the lakehouse"]) assert.equal(gaps.match(wording).length, 0, wording);
  assert.deepEqual(gaps.match("list lakehouses"), []);
  assert.deepEqual(gaps.match("share a pipeline"), []);
  assert.deepEqual(gaps.notFor("fabric/71").map((entry) => entry.is), ["Deletes a connection; it shares nothing."]);
  assert.deepEqual(gaps.notFor("fabric/70"), []);
});

test("product names between a phrase's words are not counted, every other word is, and a later occurrence of a word is tried", async () => {
  const phrases = ["share item user", "share lakehouse", "share report with", "grant item access", "grant access item", "direct access", "power bi report export"];
  const gaps = await loadGaps(reader(gapsDocument({ phrases })), live);
  assert.equal(gaps.status, "available");
  const matching = [
    "share a Power BI report with a colleague",
    "share the Sales Power BI report with Ann",
    "share this Microsoft Fabric lakehouse with a user",
    "grant Ann access to an item",
    "sharing a lakehouse with a user",
    "I shared the Sales lakehouse with Ann",
    "give her direct access",
    "who shares this lakehouse",
    "share Power BI reports, reports on sales with Ann",
    "schedule a Power BI report export",
  ];
  for (const wording of matching) assert.equal(gaps.match(wording).length, 1, wording);
  const missing = [
    "the lakehouse is shared",
    "share it now and later look at the lakehouse",
    "accessing it directly",
    "list reports shared with me",
    "list the shared Power BI reports",
    "get reports in a shared workspace",
    "share a dashboard and export the report",
    "share the Sales team quarterly finance lakehouse",
    "grant Ann access to the Sales item",
    "bring shared data into my lakehouse",
    "what external data shares exist on this Lakehouse",
    "a report export",
  ];
  for (const wording of missing) assert.equal(gaps.match(wording).length, 0, wording);
});

test("a gaps file naming a retired or unknown operation, or of an unknown version, is refused with the reason", async () => {
  const retired = await loadGaps(reader(gapsDocument({ nearest: [{ operation: "fabric/99", gives: "gone" }] })), live);
  assert.equal(retired.status, "unavailable");
  assert.equal(retired.code, "capability_gaps_unavailable");
  assert.match(retired.reason, /operation fabric\/99 is not a live operation/u);
  const version = await loadGaps(reader({ ...gapsDocument(), schema_version: "9.9" }), live);
  assert.equal(version.status, "unavailable");
  assert.match(version.reason, /declares schema_version "9\.9"/u);
  const broken = await loadGaps(reader("{"), live);
  assert.equal(broken.status, "unavailable");
});

test("a search that asks for a declared gap answers the gap first, and only then do near-matches say what they are not", async () => {
  const gaps = await loadGaps(reader(gapsDocument()), live);
  const names = { "fabric/71": "Connections_Delete", "fabric/72": "Connections_Get" };
  const runtime = {
    gaps,
    catalog: {
      search: async (query) => ({ query, filters: {}, total: 2, offset: 0, limit: 20, items: [{ id: "fabric/71" }, { id: "fabric/70" }], next_offset: null }),
      entry: (id) => ({ operation: names[id] ?? id }),
    },
  };
  const result = await operationHandlers.operation_search(runtime, { query: "share connection with a user" });
  assert.equal(Object.keys(result)[0], "capability_gaps");
  const [gap] = result.capability_gaps;
  assert.equal(gap.available, false);
  assert.equal(gap.statement, "Not offered through the public API in this test.");
  assert.deepEqual(gap.nearest, [{ id: "fabric/72", operation: "Connections_Get", gives: "Reads one connection." }]);
  assert.deepEqual(gap.not_this, [{ id: "fabric/71", operation: "Connections_Delete", is: "Deletes a connection; it shares nothing." }]);
  assert.deepEqual(result.items[0].not_for, [{ gap: "connection-sharing-test", capability: "Give a person access to one connection.", is: "Deletes a connection; it shares nothing." }]);
  assert.equal(result.items[1].not_for, undefined);
  const plain = await operationHandlers.operation_search(runtime, { query: "list connections" });
  assert.equal(plain.capability_gaps, undefined);
  assert.equal(plain.items[0].not_for, undefined);
});

test("a plan whose stated need is a declared gap carries it, a near-match goal says what it is not only then, and the digest covers the file only then", async () => {
  const gaps = await loadGaps(reader(gapsDocument()), live);
  const withGaps = { ...planningCorpus(), gaps };
  const without = planningCorpus();
  const answers = { "g1/path_parameters:connectionId": { from: "person", said: "connection c-1", id: "c-1" } };
  const asked = { operations: ["fabric/71"], need: { said: "share connection c-1 with Ann" } };
  const plan = await buildPlan(withGaps, parsePlanRequest({ goal: asked, answers }));
  assert.deepEqual(plan.capability_gaps.map((gap) => gap.id), ["connection-sharing-test"]);
  assert.deepEqual(plan.steps.find((step) => step.key === "g1").not_for, [{ gap: "connection-sharing-test", capability: "Give a person access to one connection.", is: "Deletes a connection; it shares nothing." }]);
  const view = planView(plan, (id) => id);
  assert.equal(Object.keys(view)[0], "capability_gaps");
  assert.notEqual(plan.plan_sha256, (await buildPlan(without, parsePlanRequest({ goal: asked, answers }))).plan_sha256);
  const deleting = { operations: ["fabric/71"], need: { said: "delete connection c-1" } };
  const plainDelete = await buildPlan(withGaps, parsePlanRequest({ goal: deleting, answers }));
  assert.equal(plainDelete.steps.find((step) => step.key === "g1").not_for, undefined);
  assert.equal(plainDelete.plan_sha256, (await buildPlan(without, parsePlanRequest({ goal: deleting, answers }))).plan_sha256);
  const other = { operations: ["fabric/72"], need: { said: "show connection c-1" } };
  const unrelated = await buildPlan(withGaps, parsePlanRequest({ goal: other, answers }));
  assert.equal(unrelated.capability_gaps, undefined);
  assert.equal(unrelated.plan_sha256, (await buildPlan(without, parsePlanRequest({ goal: other, answers }))).plan_sha256);
});
