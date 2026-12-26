import { planningForm } from "./support/planning-form.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { PlanInputPlanner } from "../dist/src/planning/build-inputs.js";
import { PlanInputRegistry, PlanFeedback } from "../dist/src/planning/build-state.js";

test("deferred qualifiers run after set resolution and append questions in member order without moving inputs", async () => {
  const registry = new PlanInputRegistry();
  const feedback = new PlanFeedback(registry);
  const answers = {
    given: {}, answer: () => undefined, peek: () => undefined, choiceStatus: () => new Map(), read: () => undefined,
    credentials: { secretInputs() {}, sqlTokenSets() {}, sqlTokenSiblings() {} },
  };
  const planner = new PlanInputPlanner({}, registry, {}, {}, {}, {}, answers, feedback, {});
  const members = [
    { member: "body:target", kind: "person", required: false },
    { member: "body:first", kind: "person", required: false, qualifies: ["body:target"] },
    { member: "body:required", kind: "person", required: true },
    { member: "body:second", kind: "person", required: false, qualifies: ["body:target"] },
    { member: "body:unused", kind: "person", required: false, qualifies: ["body:absent"] },
  ];
  const context = {
    key: "g1", operation: { id: "fixture/1", name: "Fixture" },
    loaded: { document: { members } }, form: planningForm({ slot_keys: new Set(members.map((member) => member.member)) }),
    bound: new Map(), depth: 0,
  };
  await planner.members(context);
  const originalRefs = registry.inputs.map((input) => input.ref);
  await planner.finishBeforeSets();
  assert.deepEqual(planner.personQuestions.map((entry) => entry.ref), ["g1/body:required"]);
  assert.equal(registry.byRef.get("g1/body:first").state, "left_out");
  registry.replace({ ...registry.byRef.get("g1/body:target"), state: "fixed", binding: { kind: "value", value: "resolved by sets" } });
  await planner.finishAfterSets();
  assert.deepEqual(registry.inputs.map((input) => input.ref), originalRefs);
  assert.deepEqual(planner.personQuestions.map((entry) => entry.ref), ["g1/body:required", "g1/body:first", "g1/body:second"]);
  assert.equal(registry.byRef.get("g1/body:first").state, "unresolved");
  assert.equal(registry.byRef.get("g1/body:second").state, "unresolved");
  assert.equal(registry.byRef.get("g1/body:unused").state, "left_out");
  assert.match(planner.personQuestions[1].question.why, /target/u);
  assert.deepEqual(feedback.questions, []);
});
