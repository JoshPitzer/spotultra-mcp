import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { buildPlan, parsePlanRequest } from "../dist/src/planning/index.js";
import { createRunner, createRunStore } from "../dist/src/runs/index.js";
import { completed, context, fakeInvoker, planningCorpus } from "./fixtures/chains.mjs";
import { settledRunner } from "./support/runs.mjs";
import { signal } from "./support/fixtures.mjs";
import { interleave } from "@spotultra/server-core";

const limits = JSON.parse(await readFile(new URL("../config/runs/limits.json", import.meta.url), "utf8"));
const texts = JSON.parse(await readFile(new URL("../config/runs/texts.json", import.meta.url), "utf8"));
const goal = { operations: ["power-bi/81"] };

function setup(parameters, key, copied) {
  const clock = { time: 0 };
  const corpus = planningCorpus();
  const entry = corpus.valueSource("power-bi/80");
  entry.document = structuredClone(entry.document);
  if (key !== undefined) entry.document.lists[0].key = key;
  if (copied) {
    const writer = corpus.valueSource("power-bi/81");
    writer.document = structuredClone(writer.document);
    writer.document.members = writer.document.members.map((member) => member.member === "body:updateDetails[].newValue" ? { member: member.member, required: member.required, kind: "same_record", source: { input: "body:updateDetails[].name", record_member: "response:value[].currentValue" } } : member);
  }
  const invoker = fakeInvoker({ "power-bi/80": () => completed({ value: parameters }), "power-bi/81": () => completed(null) });
  const runner = settledRunner(createRunner({ corpus, invoker, store: createRunStore(() => clock.time), sleep: async () => {}, now: () => clock.time }));
  const start = async (answers) => {
    const plan = await buildPlan(corpus, parsePlanRequest({ goal, answers }));
    return runner.handle({ plan_sha256: plan.plan_sha256, goal, answers }, context, signal);
  };
  const call = (request) => runner.handle(request, context, signal);
  const sent = () => invoker.sent.filter((entry) => entry.id === "power-bi/81");
  return { start, call, sent, clock };
}

const parameters = [
  { name: "Region", currentValue: "north" },
  { name: "Region ", currentValue: "north" },
  { name: "Region", currentValue: "north" },
  { name: "region", currentValue: "south" },
  { name: "Region ", currentValue: "east" },
];
const all = { "g1/body:updateDetails[].name": { set: "all" }, "g1/body:updateDetails[].newValue": { value: "west" } };

test("a list with no key keeps records whose values differ only in case or spacing, and uses each exact value once", async () => {
  const result = await setup(parameters, null).start(all);
  assert.equal(result.status, "needs_confirmation");
  assert.deepEqual(result.confirmation.writes[0].shown[0].body, { "body:updateDetails": [{ name: "Region", newValue: "west" }, { name: "Region ", newValue: "west" }, { name: "region", newValue: "west" }] });
  const step = result.steps.find((entry) => entry.step === "g1/body:updateDetails[].name");
  assert.equal(step.duplicates_dropped, 2);
  assert.ok(result.notes.includes(interleave(texts.identical_dropped, ["/v1.0/myorg/parameters", "2"])), JSON.stringify(result.notes));
});

test("a record named on a list with no key is never taken for another that differs from it only in spacing", async () => {
  const result = await setup(parameters, null).start({ "g1/body:updateDetails[].name": { each: [{ match: { name: "Region " } }] }, "g1/body:updateDetails[].newValue": { value: "west" } });
  assert.equal(result.status, "needs_answer");
  assert.equal(result.stop.reason, "several_matches");
  assert.ok(result.questions[0].facts.candidates.some((candidate) => candidate.name === "Region "), JSON.stringify(result.questions[0].facts.candidates));
});

test("a list that states a key of one member, or states no key at all, still uses each value of the input's identity once", async () => {
  for (const key of [undefined, ["response:value[].name"]]) {
    const result = await setup(parameters, key).start(all);
    assert.deepEqual(result.confirmation.writes[0].shown[0].body, { "body:updateDetails": [{ name: "Region", newValue: "west" }] }, String(key));
    assert.equal(result.steps.find((entry) => entry.step === "g1/body:updateDetails[].name").duplicates_dropped, 4);
  }
});

const one = (name) => ({ "g1/body:updateDetails[].name": { each: [name] }, "g1/body:updateDetails[].newValue": { value: "west" } });
const body = (name) => ({ "body:updateDetails": [{ name, newValue: "west" }] });

test("a record given by its exact ID is taken when another record's ID differs from it only in case or spacing", async () => {
  const result = await setup(parameters, null).start(one({ id: "Region " }));
  assert.equal(result.status, "needs_confirmation", JSON.stringify(result.stop));
  assert.deepEqual(result.confirmation.writes[0].shown[0].body, body("Region "));
});

test("a record chosen from candidates that differ only in spacing is still the one written when the review is checked again before it is confirmed", async () => {
  const { start, call, sent, clock } = setup(parameters, null);
  const asked = await start(one({ match: { name: "Region " } }));
  const token = asked.questions[0].facts.candidates.find((candidate) => candidate.id === "Region ").token;
  const pending = await start(one({ token }));
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.stop));
  assert.deepEqual(pending.confirmation.writes[0].shown[0].body, body("Region "));
  clock.time += limits.review_recheck_ms + 1;
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(done.status, "completed", JSON.stringify(done.stop ?? done.questions));
  assert.deepEqual(sent().map((entry) => entry.values), [body("Region ")]);
});

test("a list whose key has several members keeps records that share the member an input takes and differ in another, and uses a record returned twice once", async () => {
  const shared = [
    { name: "Region", currentValue: "north" },
    { name: "Region", currentValue: "south" },
    { name: "Region", currentValue: "south" },
  ];
  const result = await setup(shared, ["response:value[].name", "response:value[].currentValue"]).start(all);
  const step = result.steps.find((entry) => entry.step === "g1/body:updateDetails[].name");
  assert.equal(result.confirmation.set.count, 2, JSON.stringify(result.confirmation.set));
  assert.equal(step.duplicates_dropped, 1);
});

test("a list with no key keeps records that give one value but differ in a field the request copies from the record", async () => {
  const records = [{ name: "Region", currentValue: "north" }, { name: "Region", currentValue: "south" }, { name: "Region", currentValue: "south" }];
  const result = await setup(records, null, true).start({ "g1/body:updateDetails[].name": { set: "all" } });
  assert.equal(result.status, "needs_confirmation", JSON.stringify(result.stop ?? result.questions));
  assert.deepEqual(result.confirmation.writes[0].shown[0].body, { "body:updateDetails": [{ name: "Region", newValue: "north" }, { name: "Region", newValue: "south" }] });
  assert.equal(result.steps.find((entry) => entry.step === "g1/body:updateDetails[].name").duplicates_dropped, 1);
});

test("a record whose ID is a number is found by that ID given as text, and stays chosen when the review is checked again", async () => {
  const numbered = [{ name: 1, currentValue: "north" }, { name: 2, currentValue: "south" }];
  const { start, call, sent, clock } = setup(numbered, null);
  const pending = await start(one({ id: "2" }));
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.stop ?? pending.questions));
  assert.deepEqual(pending.confirmation.writes[0].shown[0].body, body(2));
  clock.time += limits.review_recheck_ms + 1;
  const done = await call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(done.status, "completed", JSON.stringify(done.stop ?? done.questions));
  assert.deepEqual(sent().map((entry) => entry.values), [body(2)]);
});
