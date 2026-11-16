import assert from "node:assert/strict";
import test from "node:test";
import { operationHandlers } from "../dist/src/server/operations.js";
import { satisfies } from "../dist/src/runs/match.js";
import { sharedRuntime } from "./support/corpus.mjs";
import { allLists, conditionCase, consumersOf, recordWith, shortMember, valueSourceOf } from "./support/generate.mjs";

const lists = allLists();
const api = await sharedRuntime();

const usable = new Map();

async function planned(operation, records, where, said) {
  const key = `${operation} ${records}`;
  const candidates = usable.has(key) ? [usable.get(key)] : consumersOf(operation, records);
  let refusal;
  for (const consumer of candidates) {
    const goal = { operations: [consumer.operation], need: { said } };
    const answers = { [`g1/${consumer.member}`]: { from: "person", said, set: { where } } };
    try {
      const plan = await operationHandlers.operation_plan(api, { goal, answers });
      usable.set(key, consumer);
      const ref = `g1/${consumer.member}`;
      return { condition: plan.inputs.find((input) => input.ref === ref).binding.where[0], blocked: plan.blocked.map((entry) => entry.ref) };
    } catch (error) {
      refusal = error;
      if (!["answer_ref_unknown", "plan_set_not_goal", "answer_form_invalid"].includes(error.code) || usable.has(key)) throw error;
    }
  }
  throw refusal ?? new Error("no consumer");
}

async function opposite(operation, list, condition, generated, label) {
  const ordered = condition.compare === "date" || condition.compare === "number";
  if (!ordered && generated.no === null) return;
  const where = ordered ? { absent: true } : { none_of: [generated.where] };
  const said = ordered ? "every record that has none" : `every record except ${generated.said}`;
  let made;
  try { made = await planned(operation, list.records, { [generated.short]: where }, said); }
  catch (error) {
    if (!ordered && error.code === "answer_form_invalid" && /looked up separately for each record/u.test(error.message)) return;
    assert.fail(`${label}: planning the opposite refused: ${error.code} ${error.message}`);
  }
  const holds = (record) => satisfies(record, list.records, [made.condition], new Map());
  assert.equal(holds(recordWith(generated.short, generated.yes, ordered ? generated.yes : generated.decoy === generated.yes ? generated.no : generated.decoy)), false, `${label}: the opposite does not select a record holding the value`);
  assert.equal(holds({ id: "x" }), true, `${label}: the opposite selects a record without the member`);
  if (ordered) for (const odd of ["/Date(1748772000000)/", "6/1/2025 10:00:00 AM", "many", ""]) assert.equal(holds(recordWith(generated.short, odd, odd)), false, `${label}: a value that cannot be read (${JSON.stringify(odd)}) is not counted as absent`);
  if (!ordered) assert.equal(holds(recordWith(generated.short, generated.no, generated.no)), true, `${label}: the opposite selects a record holding another value`);
}

const reachable = (operation, records) => consumersOf(operation, records).length > 0;

function check(condition, records, generated, label) {
  const holds = (value) => satisfies(recordWith(generated.short, value, generated.decoy), records, [condition], new Map());
  assert.equal(holds(generated.yes), true, `${label}: a record holding the value is selected`);
  if (generated.no !== null) assert.equal(holds(generated.no), false, `${label}: a record holding another value is not selected`);
  assert.equal(satisfies({ id: "x" }, records, [condition], new Map()), false, `${label}: a record without the member is not selected`);
}

test("every condition of every list a set can be selected from is planned and matched: a record holding the value is selected, one holding another value or none is not", async () => {
  const counts = { lists: 0, conditions: 0, byShape: {} };
  const unreached = [];
  for (const { operation, list } of lists) {
    if (!reachable(operation, list.records)) { unreached.push(operation); continue; }
    counts.lists += 1;
    for (const condition of list.conditions) {
      const generated = conditionCase(condition, list.records);
      if (generated === undefined) continue;
      const label = `${operation} ${generated.short} (${condition.compare})`;
      let built;
      let made;
      try { made = await planned(operation, list.records, { [generated.short]: generated.where }, `every record with ${generated.said}`); }
      catch (error) { assert.fail(`${label}: planning refused: ${error.code} ${error.message}`); }
      built = made.condition;
      assert.equal(built.member, condition.member, label);
      if (condition.compare === "identity" && condition.resource?.gap !== undefined && !condition.resource.gap.startsWith("external:")) {
        assert.ok(made.blocked.includes(built.ref), `${label}: a condition on a value nothing supplies is blocked, never matched`);
        counts.blocked = (counts.blocked ?? 0) + 1;
        continue;
      }
      check(built, list.records, generated, label);
      await opposite(operation, list, condition, generated, label);
      counts.conditions += 1;
      const shape = `${condition.compare}/arrays:${generated.short.split("[]").length - 1}`;
      counts.byShape[shape] = (counts.byShape[shape] ?? 0) + 1;
    }
  }
  for (const depth of [0, 1, 2, 3]) assert.ok(counts.byShape[`value/arrays:${depth}`] > 0, `no text condition at ${depth} array levels was exercised: ${JSON.stringify(counts.byShape)}`);
  for (const compare of ["value", "fixed_values", "identity", "date", "number"]) assert.ok(Object.keys(counts.byShape).some((shape) => shape.startsWith(`${compare}/`)), compare);
  assert.ok(counts.lists >= 150 && counts.conditions >= 2000, JSON.stringify(counts));
  assert.ok(unreached.length < lists.length / 3, `${unreached.length} lists have no set consumer`);
});

test("every child-list condition is planned with a condition of its child list, and the child's condition is matched the same way", async () => {
  let exercised = 0;
  const sizes = new Set();
  for (const { operation, list } of lists) {
    if (!reachable(operation, list.records)) continue;
    for (const condition of list.conditions.filter((entry) => entry.compare === "child_list")) {
      const child = (valueSourceOf(condition.child.operation).lists ?? []).find((entry) => entry.records === condition.child.records);
      const inner = child?.conditions.find((entry) => entry.compare !== "identity" && entry.compare !== "child_list");
      if (inner === undefined) continue;
      const generated = conditionCase(inner, child.records);
      const label = `${operation} -> ${condition.child.operation} ${generated.short}`;
      let built;
      try { built = (await planned(operation, list.records, { [condition.child.operation]: { where: { [generated.short]: generated.where } } }, `every record with ${generated.said}`)).condition; }
      catch (error) { assert.fail(`${label}: planning refused: ${error.code} ${error.message}`); }
      assert.equal(built.child.operation, condition.child.operation, label);
      check(built.child.where[0], child.records, generated, label);
      sizes.add(condition.child.context.length);
      exercised += 1;
    }
  }
  assert.ok(exercised >= 100, String(exercised));
  assert.ok([1, 2, 3].every((size) => sizes.has(size)), `child lists bound by 1, 2 and 3 inputs: ${[...sizes]}`);
});
