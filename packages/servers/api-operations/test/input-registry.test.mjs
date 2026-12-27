import assert from "node:assert/strict";
import test from "node:test";
import { PlanInputRegistry } from "../dist/src/planning/build-state.js";

const input = (ref, state) => ({ ref, step: "g1", member: ref, kind: "person", required: false, state });

test("an input recorded twice is a fault that shows, and one reopened is replaced once in its place", () => {
  const registry = new PlanInputRegistry();
  registry.record(input("a", "left_out"));
  registry.record(input("b", "left_out"));
  assert.throws(() => registry.record(input("a", "unresolved")), /input a twice/u);
  registry.reopen("a");
  registry.record(input("a", "unresolved"));
  assert.deepEqual(registry.inputs.map(({ ref, state }) => [ref, state]), [["a", "unresolved"], ["b", "left_out"]]);
  assert.equal(registry.byRef.get("a").state, "unresolved");
  assert.throws(() => registry.record(input("a", "stated")), /input a twice/u);
});
