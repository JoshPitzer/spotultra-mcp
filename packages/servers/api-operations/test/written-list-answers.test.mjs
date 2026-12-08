import assert from "node:assert/strict";
import test from "node:test";
import { buildPlan, parsePlanRequest } from "../dist/src/planning/index.js";
import { createRunner, createRunStore } from "../dist/src/runs/index.js";
import { completed, context, fakeInvoker, listHandlers, planningCorpus } from "./fixtures/chains.mjs";
import { inputOf as input } from "./support/plan-groups.mjs";
import { confirmedRun, settledRunner } from "./support/runs.mjs";

const signal = new AbortController().signal;
const corpus = planningCorpus();
const goal = { operations: ["power-bi/82"] };
const plan = (answers) => buildPlan(corpus, parsePlanRequest({ goal, ...(answers === undefined ? {} : { answers }) }));

test("a question about a member of a list the person writes names that list", async () => {
  const result = await plan();
  const question = result.questions.find((entry) => entry.ref === "g1/body:labels[].text");
  assert.equal(question.answer_forms.value, true);
  assert.equal(question.answer_forms.written_list, "g1/body:labels");
  assert.deepEqual(result.written_lists.map((entry) => entry.ref), ["g1/body:labels"]);
});

test("a single value for a member of a written list is the list's only element, as if the list were answered", async () => {
  const single = await plan({ "g1/body:labels[].text": { value: "Alpha" } });
  assert.deepEqual(single.blocked, []);
  assert.equal(single.runnable, true, JSON.stringify(single.questions));
  assert.deepEqual(input(single, "g1/body:labels[].text").binding, { kind: "value", value: ["Alpha"] });
  const whole = await plan({ "g1/body:labels": { each: [{ text: "Alpha" }] } });
  assert.deepEqual(input(whole, "g1/body:labels[].text").binding, input(single, "g1/body:labels[].text").binding);
});

test("a list of values for a member of a written list keeps one element for each value", async () => {
  const result = await plan({ "g1/body:labels[].text": { value: ["Alpha", "Beta"] } });
  assert.deepEqual(result.blocked, []);
  assert.deepEqual(input(result, "g1/body:labels[].text").binding, { kind: "value", value: ["Alpha", "Beta"] });
});

test("a run sends a single member value as a one-element list", async (t) => {
  const invoker = fakeInvoker(listHandlers({ "power-bi/82": () => completed(null) }));
  const runner = settledRunner(createRunner({ corpus, invoker, store: createRunStore() }));
  t.after(() => runner.close());
  const answers = { "g1/body:labels[].text": { value: "Alpha" } };
  const made = await plan(answers);
  const result = await confirmedRun(runner, { goal, answers, plan_sha256: made.plan_sha256 }, context, signal);
  assert.equal(result.status, "completed", JSON.stringify(result.stop));
  const sent = invoker.sent.filter((call) => call.id === "power-bi/82");
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].values["body:labels"], [{ text: "Alpha" }]);
});

test("a written list whose elements hold a list of their own is answered with its elements and sent with both levels", async (t) => {
  const invoker = fakeInvoker(listHandlers({ "power-bi/83": () => completed(null) }));
  const runner = settledRunner(createRunner({ corpus, invoker, store: createRunStore() }));
  t.after(() => runner.close());
  const rules = { operations: ["power-bi/83"] };
  const answers = { "g1/body:rules": { each: [{ effect: "viewer", permission: [{ attributeName: "report", includedIn: ["*"] }, { attributeName: "Lakehouse", includedIn: ["Sales"] }] }] } };
  const made = await buildPlan(corpus, parsePlanRequest({ goal: rules, answers }));
  assert.deepEqual(made.blocked, []);
  assert.equal(made.runnable, true, JSON.stringify(made.questions));
  assert.deepEqual(input(made, "g1/body:rules[].permission[].attributeName").binding, { kind: "value", value: [["Report", "Lakehouse"]] });
  const result = await confirmedRun(runner, { goal: rules, answers, plan_sha256: made.plan_sha256 }, context, signal);
  assert.equal(result.status, "completed", JSON.stringify(result.stop));
  assert.deepEqual(invoker.sent.find((call) => call.id === "power-bi/83").values["body:rules"], [{ effect: "Viewer", permission: [{ attributeName: "Report", includedIn: ["*"] }, { attributeName: "Lakehouse", includedIn: ["Sales"] }] }]);
});

test("a single value beside a list for another member of the same written list goes into every element", async (t) => {
  const invoker = fakeInvoker(listHandlers({ "power-bi/82": () => completed(null) }));
  const runner = settledRunner(createRunner({ corpus, invoker, store: createRunStore() }));
  t.after(() => runner.close());
  const answers = { "g1/body:labels[].text": { value: ["Alpha", "Beta"] }, "g1/body:labels[].color": { value: "Red" } };
  const made = await plan(answers);
  assert.deepEqual(input(made, "g1/body:labels[].color").binding, { kind: "value", value: "Red" });
  const result = await confirmedRun(runner, { goal, answers, plan_sha256: made.plan_sha256 }, context, signal);
  assert.equal(result.status, "completed", JSON.stringify(result.stop));
  assert.deepEqual(invoker.sent.find((call) => call.id === "power-bi/82").values["body:labels"], [{ text: "Alpha", color: "Red" }, { text: "Beta", color: "Red" }]);
});
