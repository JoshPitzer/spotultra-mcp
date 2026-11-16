import assert from "node:assert/strict";
import test from "node:test";
import { operationHandlers } from "../dist/src/server/operations.js";
import { sharedRuntime } from "./support/corpus.mjs";
import { liveOperations } from "./support/generate.mjs";

const api = await sharedRuntime();
const where = JSON.parse(await (await import("node:fs/promises")).readFile(new URL("../config/planning/where.json", import.meta.url), "utf8"));
const fits = (compare, operator) => where.operators[operator]?.compare.includes(compare) === true;

test("every live operation plans with no answers: the plan builds, each set question finds its list, and each condition offers only operators its comparison takes", async () => {
  const seen = { operations: 0, questions: 0, lists: new Set(), conditions: 0, refused: [] };
  for (const id of liveOperations) {
    let plan;
    try { plan = await operationHandlers.operation_plan(api, { goal: { operations: [id], need: { said: "sweep" } }, answers: {} }); }
    catch (error) { seen.refused.push(`${id}: ${error.code} ${error.message}`); continue; }
    seen.operations += 1;
    assert.equal(typeof plan.plan_sha256, "string", id);
    assert.equal(plan.runnable, plan.questions.length === 0 && plan.blocked.length === 0, id);
    for (const question of plan.questions) {
      seen.questions += 1;
      assert.ok(typeof question.ask === "string" && question.ask.length > 0 && !question.ask.includes("undefined"), `${id} ${question.ref}: ${question.ask}`);
      const set = question.answer_forms.set;
      if (set === undefined || set.conditions_in === undefined) continue;
      const list = plan.lists?.[set.conditions_in];
      assert.ok(list !== undefined, `${id} ${question.ref}: conditions_in ${set.conditions_in} is not in lists`);
      seen.lists.add(set.conditions_in);
      for (const condition of list.conditions) {
        seen.conditions += 1;
        for (const operator of condition.operators ?? []) assert.ok(fits(condition.compare, operator), `${id} ${set.conditions_in} ${condition.member}: ${operator} on ${condition.compare}`);
        if (condition.compare === "fixed_values") assert.ok(Array.isArray(condition.values) && condition.values.length > 0, `${id} ${condition.member} has no values`);
      }
    }
    for (const key of Object.keys(plan.lists ?? {})) assert.ok(plan.questions.some((question) => question.answer_forms.set?.conditions_in === key), `${id}: lists holds ${key}, which no question refers to`);
  }
  assert.deepEqual(seen.refused, []);
  assert.equal(seen.operations, liveOperations.length);
  assert.ok(seen.lists.size >= 100, String(seen.lists.size));
});

test("every input or wrapper a request cannot be sent without is either given, asked for, or named in a question that lists the inputs able to fill it, for every operation", async () => {
  const under = (member, address) => member === address || member.startsWith(`${address}.`) || member.startsWith(`${address}[]`);
  let groups = 0;
  let asked = 0;
  for (const id of liveOperations) {
    const form = await api.planning.form(id);
    const plan = await operationHandlers.operation_plan(api, { goal: { operations: [id], need: { said: "sweep" } }, answers: {} });
    for (const group of form.required_groups.filter((entry) => entry.always && !entry.address.includes("[]"))) {
      groups += 1;
      const inputs = plan.inputs.filter((input) => input.ref.startsWith("g1/") && !input.ref.slice(3).includes("/") && (under(input.ref.slice(3), group.address) || under(group.address, input.ref.slice(3))));
      const settled = inputs.some((input) => input.state !== "left_out" && input.state !== "not_chosen");
      const question = plan.questions.find((entry) => entry.ref === `g1/required:${group.address}`);
      const blocked = plan.blocked.some((entry) => entry.ref === `g1/required:${group.address}`);
      assert.ok(settled || question !== undefined || blocked, `${id}: nothing gives, asks for or names ${group.address}`);
      if (question === undefined) continue;
      asked += 1;
      assert.ok(question.answer_forms.one_of.length > 0 && question.answer_forms.one_of.every((ref) => plan.optional.some((entry) => entry.ref === ref) || plan.inputs.some((input) => input.ref === ref)), `${id} ${group.address}`);
      assert.equal(plan.runnable, false, id);
    }
  }
  assert.ok(groups > 1500, String(groups));
  assert.ok(asked >= 60, `questions for an input or wrapper nothing was given for: ${asked}`);
});
