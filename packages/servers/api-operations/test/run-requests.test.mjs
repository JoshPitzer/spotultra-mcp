import assert from "node:assert/strict";
import test from "node:test";
import { buildPlan, parsePlanRequest } from "../dist/src/planning/index.js";
import { createRunner, createRunStore } from "../dist/src/runs/index.js";
import { context, fakeInvoker, listHandlers, planningCorpus } from "./fixtures/chains.mjs";

const signal = new AbortController().signal;

test("start projection validation precedes admission and repeated starts bypass replanning and projection checks", async (t) => {
  const base = planningCorpus();
  const corpus = { ...base, form: async (id) => ({ ...await base.form(id), selectable: ["response:value[].id"] }) };
  const invoker = fakeInvoker(listHandlers());
  const store = createRunStore();
  let created = 0;
  const runner = createRunner({ corpus, invoker, store: { ...store, create: (...args) => { created += 1; return store.create(...args); } } });
  t.after(() => runner.close());
  const goal = { operations: ["fabric/2"] };
  const answers = { "g1/path_parameters:workspaceId": { match: { displayName: "ABC" } } };
  const plan = await buildPlan(corpus, parsePlanRequest({ goal, answers }));
  const request = { goal, answers, plan_sha256: plan.plan_sha256, start_token: "projection" };
  await assert.rejects(runner.handle({ ...request, select: ["response:missing"] }, context, signal), { code: "run_select_invalid" });
  assert.equal(created, 0);
  assert.equal(invoker.sent.length, 0);
  const first = await runner.handle({ ...request, select: ["response:value[].id"] }, context, signal);
  const sent = invoker.sent.length;
  const again = await runner.handle({ ...request, plan_sha256: "changed", select: ["response:missing"] }, context, signal);
  assert.equal(again.run_id, first.run_id);
  assert.equal(created, 1);
  assert.equal(invoker.sent.length, sent);
});
