import assert from "node:assert/strict";
import test from "node:test";
import { operationHandlers } from "../dist/src/server/operations.js";
import { corpusRuntime, signal } from "./support/corpus.mjs";
import { liveOperations } from "./support/generate.mjs";
import { fakeService } from "./support/service.mjs";

test("a run refused because its plan is not runnable carries the reply operation_plan gives for the same goal and answers, and sends nothing, for every operation whose bare goal has a question or a blocked input", async (t) => {
  const calls = [];
  const api = await corpusRuntime(t, fakeService(calls));
  let proven = 0;
  for (const id of liveOperations) {
    const request = { goal: { operations: [id] }, answers: {} };
    let plan;
    try { plan = await operationHandlers.operation_plan(api, request); } catch { continue; }
    if (plan.runnable) continue;
    calls.length = 0;
    await assert.rejects(operationHandlers.operation_run(api, request, signal), (error) => {
      assert.equal(error.code, "plan_not_runnable", id);
      assert.deepEqual(error.details.reply, plan, id);
      return true;
    }, id);
    assert.equal(calls.length, 0, `${id}: nothing was sent`);
    proven += 1;
  }
  t.diagnostic(`${proven} operations proven`);
  assert.ok(proven >= 500, `${proven} proven`);
});
