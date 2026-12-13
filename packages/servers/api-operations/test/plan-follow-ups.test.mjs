import assert from "node:assert/strict";
import test from "node:test";
import { operationHandlers } from "../dist/src/server/operations.js";
import { sharedRuntime } from "./support/corpus.mjs";
import { contractOf, liveOperations } from "./support/generate.mjs";
import { planOf as internalPlan } from "./support/plan-groups.mjs";

const api = await sharedRuntime();
const keyOf = new Map(liveOperations.map((id) => [`${contractOf(id).plane}/${contractOf(id).spotultra_id}`, id]));
const declared = (id) => contractOf(id).response.variants.flatMap((variant) => {
  const read = variant.lifecycle.read;
  return read?.result === undefined ? [] : [{ read, result: read.result }];
});
const planOf = (id) => internalPlan(api, { goal: { operations: [id] }, answers: {} });

test("a plan names, for each step whose contract declares a result read, that read and its context, whatever was read before it; a step without one names none", async () => {
  const producers = liveOperations.filter((id) => declared(id).length > 0);
  assert.ok(producers.length > 0);
  for (const id of producers) {
    const plan = await planOf(id);
    for (const { read, result } of declared(id)) {
      const found = plan.follow_ups.find((entry) => entry.result_operation === keyOf.get(`${result.plane}/${result.spotultra_id}`));
      assert.ok(found !== undefined, `${id}: ${JSON.stringify(plan.follow_ups)}`);
      assert.equal(found.state_operation, keyOf.get(`${read.plane}/${read.spotultra_id}`), id);
      assert.equal(found.operation, id);
      const bound = result.bindings.filter((binding) => read.bindings.some((entry) => entry.to === binding.from));
      assert.equal(found.result_context.length, bound.length, id);
      for (const binding of bound) assert.ok(found.result_context.some((entry) => entry.input.endsWith(binding.to.slice(binding.to.indexOf(":")))), `${id} ${binding.to}`);
    }
  }
  const plain = liveOperations.find((id) => declared(id).length === 0 && contractOf(id).method === "GET");
  assert.deepEqual((await planOf(plain)).follow_ups ?? [], []);
  assert.equal((await operationHandlers.operation_plan(api, { goal: { operations: [producers[0]] }, answers: {} })).follow_ups, undefined);
});
