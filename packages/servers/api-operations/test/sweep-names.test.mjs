import assert from "node:assert/strict";
import test from "node:test";
import { fittingValues, mapAllowedValue } from "../dist/src/planning/index.js";
import { operationHandlers } from "../dist/src/server/operations.js";
import { sharedRuntime } from "./support/corpus.mjs";
import { allLists, consumersOf, enumOf, liveOperations, shortMember, valueSourceOf } from "./support/generate.mjs";

const api = await sharedRuntime();
const lists = allLists();

const allowedOf = (holder) => holder.enum_ref !== undefined ? enumOf(holder.enum_ref) : holder.values;

const named = [
  ...liveOperations.flatMap((id) => valueSourceOf(id).members.filter((member) => member.meanings !== undefined && member.kind === "fixed_values").map((member) => ({ at: `${id} ${member.member}`, allowed: allowedOf(member.source), meanings: member.meanings, ref: member.source.enum_ref }))),
  ...lists.flatMap(({ operation, list }) => list.conditions.filter((condition) => condition.meanings !== undefined).map((condition) => ({ at: `${operation} ${condition.member}`, allowed: allowedOf(condition), meanings: condition.meanings, ref: condition.enum_ref, operation, list, condition }))),
];

const spellings = (name) => [name, name.toUpperCase(), name.toLowerCase(), name.replaceAll(" ", "-"), name.replaceAll(" ", "")];

test("every name the corpus gives a value maps to that value, however it is spelled", () => {
  const counts = { places: named.length, lists: new Set(), names: 0, shared: 0 };
  for (const entry of named) {
    counts.lists.add(entry.ref ?? JSON.stringify(entry.allowed));
    for (const [value, names] of Object.entries(entry.meanings)) {
      const held = entry.allowed.find((candidate) => String(candidate) === value);
      assert.notEqual(held, undefined, `${entry.at}: ${value} is an allowed value`);
      for (const name of names) {
        counts.names += 1;
        for (const word of spellings(name)) {
          const fitting = fittingValues(word, entry.allowed, entry.meanings);
          assert.ok(fitting.includes(held), `${entry.at}: ${JSON.stringify(word)} fits ${value}`);
          if (fitting.length === 1) assert.equal(mapAllowedValue(word, entry.allowed, entry.meanings), held, `${entry.at}: ${JSON.stringify(word)}`);
          else counts.shared += 1;
        }
      }
    }
  }
  assert.ok(counts.places >= 250, `${counts.places} places carry names`);
  assert.ok(counts.lists.size >= 80, `${counts.lists.size} value lists carry names`);
  assert.ok(counts.shared * 20 < counts.names, `${counts.shared} of ${counts.names} names fit more than one value`);
});

test("the item types: every named value is reached by each of its names, a word that fits several is never picked, and the names cover more than a ruling's few", () => {
  for (const ref of [8, 238]) {
    const entry = named.find((candidate) => candidate.ref === ref);
    assert.notEqual(entry, undefined, `enum ${ref} carries names somewhere`);
    const values = Object.keys(entry.meanings);
    assert.ok(values.length >= 10, `enum ${ref}: ${values.length} values have a name`);
    for (const [value, names] of Object.entries(entry.meanings)) for (const name of names) for (const word of spellings(name)) assert.equal(mapAllowedValue(word, entry.allowed, entry.meanings), value, `enum ${ref}: ${word}`);
    const words = { dataset: "SemanticModel", "Power BI report": "Report", "power bi semantic model": "SemanticModel", "data activator": "Reflex", "data warehouse": "Warehouse", warehouse: "Warehouse", "machine learning model": "MLModel", "sql analytics endpoint": "SQLEndpoint", "kql database": "KQLDatabase", pipeline: "DataPipeline", "spark job definition": "SparkJobDefinition", lakehouse: "Lakehouse" };
    for (const [word, value] of Object.entries(words)) assert.equal(mapAllowedValue(word, entry.allowed, entry.meanings), value, `enum ${ref}: ${word}`);
    for (const word of ["model", "database", "catalog"]) {
      const fitting = fittingValues(word, entry.allowed, entry.meanings);
      assert.ok(fitting.length > 1 && fitting.length < 10, `enum ${ref}: ${word} fits ${fitting.length}`);
      assert.ok(fitting.every((value) => value.toLowerCase().endsWith(word)), `enum ${ref}: ${word} fits only values that end in it`);
      assert.equal(mapAllowedValue(word, entry.allowed, entry.meanings), undefined);
    }
    assert.deepEqual(fittingValues("spreadsheet", entry.allowed, entry.meanings), []);
  }
});

async function plan(operation, list, short, word) {
  let refusal;
  for (const consumer of consumersOf(operation, list.records)) {
    const said = `every ${word}`;
    try {
      const made = await operationHandlers.operation_plan(api, { goal: { operations: [consumer.operation], need: { said } }, answers: { [`g1/${consumer.member}`]: { from: "person", said, set: { where: { [short]: word } } } } });
      return { made, ref: `g1/${consumer.member}` };
    } catch (error) {
      refusal = error;
      if (!["answer_ref_unknown", "plan_set_not_goal", "answer_form_invalid"].includes(error.code)) throw error;
    }
  }
  return { refusal };
}

test("a plan takes a value by any of its names in every list condition that has names, and a word that fits several values is asked about with only those offered", async () => {
  const counts = { conditions: 0, names: 0, asked: 0 };
  for (const entry of named.filter((candidate) => candidate.condition !== undefined)) {
    if (consumersOf(entry.operation, entry.list.records).length === 0) continue;
    const short = shortMember(entry.list.records, entry.condition.member);
    counts.conditions += 1;
    for (const [value, names] of Object.entries(entry.meanings)) {
      const name = names.at(-1);
      if (fittingValues(name, entry.allowed, entry.meanings).length !== 1) continue;
      const { made, ref, refusal } = await plan(entry.operation, entry.list, short, name);
      if (made === undefined) { assert.match(refusal.message, /looked up separately|not offered|is not a condition/u, `${entry.at} ${name}: ${refusal.code} ${refusal.message}`); break; }
      const built = made.inputs.find((input) => input.ref === ref).binding.where.find((condition) => condition.member === entry.condition.member);
      assert.equal(String(built.value), value, `${entry.at}: ${name}`);
      counts.names += 1;
    }
    const several = ["model", "database"].find((word) => fittingValues(word, entry.allowed, entry.meanings).length > 1);
    if (several === undefined) continue;
    const { made } = await plan(entry.operation, entry.list, short, several);
    if (made === undefined) continue;
    const question = made.questions.find((candidate) => candidate.kind === "condition" && candidate.answer_forms?.values !== undefined);
    assert.notEqual(question, undefined, `${entry.at}: ${several} is asked about`);
    assert.deepEqual(question.answer_forms.values, fittingValues(several, entry.allowed, entry.meanings), `${entry.at}: only the fitting values are offered`);
    for (const value of Object.keys(question.answer_forms.meanings ?? {})) assert.ok(question.answer_forms.values.includes(value));
    counts.asked += 1;
  }
  assert.ok(counts.conditions >= 40, `${counts.conditions} conditions`);
  assert.ok(counts.names >= 150, `${counts.names} names planned`);
  assert.ok(counts.asked >= 10, `${counts.asked} questions narrowed`);
});
