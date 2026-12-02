import assert from "node:assert/strict";
import test from "node:test";
import { operationHandlers } from "../dist/src/server/operations.js";
import { satisfies } from "../dist/src/runs/match.js";
import { corpusSweep, sharedRuntime } from "./support/corpus.mjs";
import { allLists, conditionCase, consumersOf, enumOf, recordWith, shortMember, valueSourceOf } from "./support/generate.mjs";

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
      return { condition: plan.inputs.find((input) => input.ref === ref).binding.where[0], blocked: plan.blocked.map((entry) => entry.ref), questions: plan.questions.filter((question) => question.ref.startsWith(ref + "/")) };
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

test("every condition of every list a set can be selected from is planned and matched: a record holding the value is selected, one holding another value or none is not", corpusSweep, async () => {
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

test("every list takes 'has no value' for one condition of every kind it offers: a record without the field, with null or with an empty text is selected, one holding a value is not, and a list inside the record counts as none when no element has one", async () => {
  const counts = {};
  for (const { operation, list } of lists) {
    if (!reachable(operation, list.records)) continue;
    const taken = new Set();
    for (const condition of list.conditions) {
      const generated = conditionCase(condition, list.records);
      const kind = `${condition.compare}${generated?.short.includes("[]") ? " in a list" : ""}`;
      if (generated === undefined || taken.has(kind)) continue;
      const label = `${operation} ${generated.short} (${kind})`;
      let made;
      try { made = await planned(operation, list.records, { [generated.short]: { absent: true } }, "every record that has none"); }
      catch (error) { assert.fail(`${label}: planning refused: ${error.code} ${error.message}`); }
      taken.add(kind);
      assert.deepEqual([made.condition.member, made.condition.applied], [condition.member, "after-reading"], label);
      const holds = (record) => satisfies(record, list.records, [made.condition], new Map());
      assert.equal(holds({ id: "x" }), true, `${label}: a record without the field`);
      assert.equal(holds(recordWith(generated.short, generated.yes, generated.yes)), false, `${label}: a record holding a value`);
      assert.equal(holds(recordWith(generated.short, null, null)), true, `${label}: a record holding null`);
      const ordered = condition.compare === "date" || condition.compare === "number";
      if (!ordered) assert.equal(holds(recordWith(generated.short, "", "")), true, `${label}: a record holding an empty text`);
      if (generated.short.includes("[]")) {
        const empty = recordWith(generated.short, generated.yes, generated.yes);
        empty[generated.short.split(/\[\]|\./u)[0]] = [];
        if (!generated.short.split("[]")[0].includes(".")) assert.equal(holds(empty), true, `${label}: a record whose list is empty`);
      }
      counts[kind] = (counts[kind] ?? 0) + 1;
    }
  }
  for (const kind of ["value", "identity", "fixed_values", "date", "number", "value in a list", "identity in a list", "fixed_values in a list"]) assert.ok((counts[kind] ?? 0) >= 10, `${kind}: ${JSON.stringify(counts)}`);
});

test("absent is refused beside another key and inside a list of values, with the form it takes, and an object no condition takes is refused with the forms the condition does take", async () => {
  let checked = 0;
  for (const { operation, list } of lists) {
    if (!reachable(operation, list.records) || checked >= 60) continue;
    const identity = list.conditions.find((condition) => condition.compare === "identity" && condition.resource?.operation !== undefined && !shortMember(list.records, condition.member).includes("[]"));
    const text = list.conditions.find((condition) => condition.compare === "value" && !shortMember(list.records, condition.member).includes("[]"));
    for (const [condition, where, expected] of [
      [text, { absent: true, contains: "x" }, /absent is stated as \{"absent": true\} alone/u],
      [text, { any_of: [{ absent: true }] }, /absent is stated as|any_of|one value/u],
      [identity, { absent: false }, /absent is stated as \{"absent": true\} alone/u],
      [identity, { before: "2026-01-01" }, /exactly one of these keys: .*absent.*A match may name only these members/u],
    ]) {
      if (condition === undefined) continue;
      const short = shortMember(list.records, condition.member);
      await assert.rejects(planned(operation, list.records, { [short]: where }, "every record that has none"), (error) => error.code === "answer_form_invalid" && expected.test(error.message), `${operation} ${short} ${JSON.stringify(where)}`);
      checked += 1;
    }
  }
  assert.ok(checked >= 40, String(checked));
});

test("every child list takes 'no record' and 'no record that meets this', planned for each and read back in words", async () => {
  let exercised = 0;
  for (const { operation, list } of lists) {
    if (!reachable(operation, list.records)) continue;
    for (const condition of list.conditions.filter((entry) => entry.compare === "child_list")) {
      const child = (valueSourceOf(condition.child.operation).lists ?? []).find((entry) => entry.records === condition.child.records);
      const label = `${operation} -> ${condition.child.operation}`;
      let none;
      try { none = (await planned(operation, list.records, { [condition.child.operation]: { none: true } }, "every record that has none")).condition; }
      catch (error) { assert.fail(`${label}: planning 'no record' refused: ${error.code} ${error.message}`); }
      assert.deepEqual([none.child.operation, none.child.none, none.child.where], [condition.child.operation, true, []], label);
      const inner = child?.conditions.find((entry) => entry.compare !== "identity" && entry.compare !== "child_list");
      if (inner !== undefined) {
        const generated = conditionCase(inner, child.records);
        const some = (await planned(operation, list.records, { [condition.child.operation]: { none: { [generated.short]: generated.where } } }, `every record with none that has ${generated.said}`)).condition;
        assert.equal(some.child.none, true, label);
        check(some.child.where[0], child.records, generated, label);
      }
      await assert.rejects(planned(operation, list.records, { [condition.child.operation]: { none: false } }, "every record"), (error) => error.code === "answer_form_invalid" && /only where or only none/u.test(error.message), label);
      exercised += 1;
    }
  }
  assert.ok(exercised >= 150, String(exercised));
});

const drop = (text) => text.slice(0, 2) + text.slice(3);

test("every allowed-value condition of every list: the code itself is taken, a paraphrase is never taken and the plan asks with the question for the person, and a near word puts the value among the likely ones without choosing it", async () => {
  const counts = { code: 0, paraphrase: 0, near: 0, mapped: 0 };
  for (const { operation, list } of lists) {
    if (!reachable(operation, list.records)) continue;
    for (const condition of list.conditions) {
      if (condition.compare !== "fixed_values") continue;
      const generated = conditionCase(condition, list.records);
      if (typeof generated.yes !== "string") continue;
      const label = `${operation} ${generated.short}`;
      const allowed = condition.values ?? enumOf(condition.enum_ref);
      const exact = await planned(operation, list.records, { [generated.short]: generated.yes }, `every record with ${generated.yes}`);
      assert.equal(exact.condition.value, generated.yes, label);
      assert.equal(exact.questions.filter((question) => question.answer_forms.clarify !== undefined).length, 0, label);
      counts.code += 1;
      const vague = await planned(operation, list.records, { [generated.short]: generated.yes }, "all of that one sort");
      const asked = vague.questions.find((question) => question.answer_forms.clarify !== undefined);
      assert.notEqual(asked, undefined, `${label}: a value the person did not say is asked about`);
      assert.equal(vague.condition.value, undefined, `${label}: and is not taken`);
      assert.ok(asked.answer_forms.values.length === allowed.length && allowed.every((value) => asked.answer_forms.values.includes(value)), `${label}: every allowed value is listed`);
      assert.ok(asked.answer_forms.clarify.likely.includes(generated.yes) && asked.answer_forms.values[0] === asked.answer_forms.clarify.likely[0], `${label}: the value the client gave is among the likely ones, which come first`);
      assert.match(asked.answer_forms.clarify.ask_the_person, /^For .+, which do you mean: .+\?$/u, label);
      assert.match(asked.answer_forms.clarify.says, /Do not choose one and do not answer this yourself: ask the person/u, label);
      assert.match(asked.answer_forms.clarify.why, /does not stand in the person's words/u, label);
      counts.paraphrase += 1;
      if (generated.yes.length >= 6) {
        const near = drop(generated.yes);
        if (!allowed.includes(near)) {
          const typo = await planned(operation, list.records, { [generated.short]: near }, `every record with ${near}`);
          const question = typo.questions.find((entry) => entry.answer_forms.clarify !== undefined);
          if (typo.condition.value === undefined) {
            assert.notEqual(question, undefined, `${label}: ${near} is asked about`);
            assert.ok(question.answer_forms.clarify.likely.includes(generated.yes), `${label}: ${near} is close to ${generated.yes}`);
            assert.match(question.answer_forms.clarify.why, /is none of the allowed values|fits several/u, label);
            counts.near += 1;
          }
        }
      }
      const name = Object.entries(condition.meanings ?? {}).find(([value]) => value === generated.yes)?.[1][0];
      if (name === undefined) continue;
      const made = await planned(operation, list.records, { [generated.short]: name }, `every record with ${name}`);
      assert.deepEqual([made.condition.value, made.condition.mapped_from], [generated.yes, name], label);
      counts.mapped += 1;
    }
  }
  assert.ok(counts.code >= 300 && counts.paraphrase >= 300 && counts.near >= 150 && counts.mapped >= 5, JSON.stringify(counts));
});
