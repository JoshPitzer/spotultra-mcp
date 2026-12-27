import assert from "node:assert/strict";
import test from "node:test";
import { buildPlan, mapAllowedValue, parsePlanRequest, planView } from "../dist/src/planning/index.js";
import { fittingValues, likelyValues } from "../dist/src/planning/words.js";
import { sharedRuntime } from "./support/corpus.mjs";
import { allLists, consumersOf, enumOf, liveOperations, shortMember, valueSourceOf } from "./support/generate.mjs";
import { formOf, inputEntries, narrowValues, questionOf, valuesOf } from "./support/plan-groups.mjs";

const api = await sharedRuntime();
const lists = allLists();

const allowedOf = (holder) => holder.enum_ref !== undefined ? enumOf(holder.enum_ref) : holder.values;

const named = [
  ...liveOperations.flatMap((id) => valueSourceOf(id).members.filter((member) => member.meanings !== undefined && member.kind === "fixed_values").map((member) => ({ at: `${id} ${member.member}`, allowed: allowedOf(member.source), meanings: member.meanings, ref: member.source.enum_ref }))),
  ...lists.flatMap(({ operation, list }) => list.conditions.filter((condition) => condition.meanings !== undefined).map((condition) => ({ at: `${operation} ${condition.member}`, allowed: allowedOf(condition), meanings: condition.meanings, ref: condition.enum_ref, operation, list, condition }))),
];

const ending = (word, allowed) => allowed.filter((value) => typeof value === "string" && value.toLowerCase().endsWith(word));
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
  assert.ok(counts.places >= 120, `${counts.places} places carry names`);
  assert.ok(counts.lists.size >= 25, `${counts.lists.size} value lists carry names`);
  assert.ok(counts.shared * 20 < counts.names, `${counts.shared} of ${counts.names} names fit more than one value`);
});

test("the item types: every named value is reached by each of its names, a word that fits several is never picked, and the names cover more than a ruling's few", () => {
  for (const ref of [8, 238]) {
    const entry = named.find((candidate) => candidate.ref === ref);
    assert.notEqual(entry, undefined, `enum ${ref} carries names somewhere`);
    const values = Object.keys(entry.meanings);
    assert.ok(values.length >= 5, `enum ${ref}: ${values.length} values have a name`);
    for (const [value, names] of Object.entries(entry.meanings)) for (const name of names) for (const word of spellings(name)) assert.equal(mapAllowedValue(word, entry.allowed, entry.meanings), value, `enum ${ref}: ${word}`);
    const words = { dataset: "SemanticModel", report: "Report", "semantic model": "SemanticModel", "data pipeline": "DataPipeline", "paginated-report": "PaginatedReport", "data activator": "Reflex", "data warehouse": "Warehouse", warehouse: "Warehouse", "machine learning model": "MLModel", "sql analytics endpoint": "SQLEndpoint", "kql database": "KQLDatabase", "spark job definition": "SparkJobDefinition", lakehouse: "Lakehouse" };
    for (const [word, value] of Object.entries(words)) assert.equal(mapAllowedValue(word, entry.allowed, entry.meanings), value, `enum ${ref}: ${word}`);
    for (const word of ["model", "database", "catalog"]) {
      const likely = likelyValues([word], entry.allowed, entry.meanings);
      assert.ok(likely.length > 1 && entry.allowed.filter((value) => value.toLowerCase().endsWith(word)).every((value) => likely.includes(value)), `enum ${ref}: ${word} is likely one of those that end in it`);
      assert.equal(mapAllowedValue(word, entry.allowed, entry.meanings), undefined);
    }
    assert.deepEqual(fittingValues("spreadsheet", entry.allowed, entry.meanings), []);
  }
});

async function plan(operation, list, short, word) {
  let refusal;
  for (const consumer of consumersOf(operation, list.records)) {
    try {
      const internal = await buildPlan(api.planning, parsePlanRequest({ goal: { operations: [consumer.operation] }, answers: { [`g1/${consumer.member}`]: { set: { where: { [short]: word } } } } }));
      if (internal.inputs.find((input) => input.ref === `g1/${consumer.member}`).state === "awaiting_choice") continue;
      return { made: internal, reply: planView(internal), ref: `g1/${consumer.member}` };
    } catch (error) {
      refusal = error;
      if (!["answers_refused", "plan_set_not_goal"].includes(error.code)) throw error;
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
      const built = inputEntries(made).find((input) => input.ref === ref).binding.where.find((condition) => condition.member === entry.condition.member);
      assert.equal(String(built.value), value, `${entry.at}: ${name}`);
      counts.names += 1;
    }
    const several = ["model", "database"].find((word) => fittingValues(word, entry.allowed, entry.meanings).length === 0 && ending(word, entry.allowed).length > 1);
    if (several === undefined) continue;
    const { made, reply } = await plan(entry.operation, entry.list, short, several);
    if (made === undefined) continue;
    const question = made.questions.find((candidate) => candidate.kind === "condition" && candidate.answer_forms?.values !== undefined);
    assert.notEqual(question, undefined, `${entry.at}: ${several} is asked about`);
    const fitting = ending(several, entry.allowed);
    const shown = questionOf(reply, question.ref);
    const listed = valuesOf(reply, shown.form.values);
    assert.deepEqual(listed, question.answer_forms.values, `${entry.at}: the reply lists the question's values`);
    assert.deepEqual(listed.slice(0, question.answer_forms.clarify.likely.length), question.answer_forms.clarify.likely, `${entry.at}: the likely values come first`);
    assert.ok(fitting.every((value) => question.answer_forms.clarify.likely.includes(value)), `${entry.at}: every value the word fits is among the likely ones`);
    assert.match(question.answer_forms.clarify.why, /none of the allowed values/u);
    assert.match(shown.ask, /none of the allowed values/u);
    assert.equal(shown.form.meanings, undefined);
    for (const value of Object.keys(question.answer_forms.meanings ?? {})) assert.ok(listed.map(String).includes(value));
    counts.asked += 1;
  }
  assert.ok(counts.conditions >= 40, `${counts.conditions} conditions`);
  assert.ok(counts.names >= 150, `${counts.names} names planned`);
  assert.ok(counts.asked >= 10, `${counts.asked} questions narrowed`);
});

test("a record named with match or narrow_by on a member with allowed values is found by any name of the value, for every input that can be narrowed, and the question offers the names", async () => {
  const { lookupCandidates } = await import("../dist/src/runs/match.js");
  const narrowed = liveOperations.flatMap((id) => valueSourceOf(id).members.filter((member) => member.kind === "identity" && (member.source?.select_by ?? []).length > 0).map((member) => ({ id, member })));
  const counts = { inputs: narrowed.length, named: 0, names: 0, offered: 0 };
  const asked = new Set();
  for (const { id, member } of narrowed) {
    const source = member.source;
    const list = (valueSourceOf(source.operation).lists ?? []).find((entry) => entry.records === source.records);
    for (const by of source.select_by) {
      const meanings = list?.conditions.find((condition) => condition.member === by.member)?.meanings;
      if (meanings === undefined) continue;
      counts.named += 1;
      const values = enumOf(by.enum_ref);
      const narrow = new Map([[by.member, { values, meanings }]]);
      const short = shortMember(source.records, by.member);
      const records = values.map((value, index) => { const record = { id: `r-${index}` }; short.split(".").reduce((node, key, at, keys) => node[key] ??= at === keys.length - 1 ? value : {}, record); return record; });
      const flat = { ...source, records: "response:value[]", identity: "response:value[].id", name: null, match_on: [], select_by: [{ ...by, member: `response:value[].${short}` }] };
      const flatNarrow = new Map([[`response:value[].${short}`, { values, meanings }]]);
      for (const [value, names] of Object.entries(meanings)) {
        for (const name of names) {
          if (fittingValues(name, values, meanings).length !== 1) continue;
          const found = lookupCandidates(records, flat, { match: { [`response:value[].${short}`]: name } }, flatNarrow, []);
          assert.deepEqual(found.map((record) => record.id), [`r-${values.findIndex((candidate) => String(candidate) === value)}`], `${id} ${member.member}: ${name}`);
          counts.names += 1;
        }
      }
      assert.equal(narrow.size, 1);
      if (asked.has(`${id} ${member.member}`) || asked.size >= 40) continue;
      asked.add(`${id} ${member.member}`);
      const plan = await buildPlan(api.planning, parsePlanRequest({ goal: { operations: [id] }, answers: {} }));
      const reply = planView(plan);
      const question = plan.questions.find((candidate) => candidate.ref === `g1/${member.member}`);
      if (question === undefined) continue;
      const offered = question.answer_forms.narrow_by.find((entry) => entry.member === short);
      const ruled = [...member.records?.requires ?? [], ...member.records?.excludes ?? []].some((rule) => rule.member === by.member);
      assert.deepEqual(offered?.meanings, ruled ? Object.fromEntries(Object.entries(meanings).filter(([value]) => offered.values.includes(value))) : meanings, `${id} ${member.member}`);
      const form = formOf(reply, question.ref);
      assert.deepEqual(narrowValues(reply, form, short), offered.values, `${id} ${member.member}: narrow_by names its values`);
      assert.equal(JSON.stringify(form).includes("meanings"), false, `${id} ${member.member}`);
      counts.offered += 1;
    }
  }
  assert.ok(counts.inputs >= 139, `${counts.inputs} inputs can be narrowed`);
  assert.ok(counts.named >= 100 && counts.names >= 500 && counts.offered >= 20, JSON.stringify(counts));
});

test("a text that says more or less than one value is never taken for it, in every place with allowed values", () => {
  const places = [
    ...liveOperations.flatMap((id) => valueSourceOf(id).members.filter((member) => member.kind === "fixed_values" && member.source.fixed_value === undefined).map((member) => ({ at: `${id} ${member.member}`, allowed: allowedOf(member.source), meanings: member.meanings }))),
    ...liveOperations.flatMap((id) => (valueSourceOf(id).choices ?? []).map((choice) => ({ at: `${id} ${choice.at}`, allowed: choice.branches.map((branch) => branch.name ?? branch.value) }))),
    ...lists.flatMap(({ operation, list }) => list.conditions.filter((condition) => condition.compare === "fixed_values").map((condition) => ({ at: `${operation} ${condition.member}`, allowed: allowedOf(condition), meanings: condition.meanings }))),
  ];
  let traps = 0;
  for (const { at, allowed, meanings } of places) {
    const known = new Set([...allowed.map(String), ...Object.values(meanings ?? {}).flat()].map((value) => value.toLowerCase().replace(/[\s\-_./]+/gu, "")));
    for (const value of allowed.filter((entry) => typeof entry === "string")) {
      const other = allowed.find((entry) => entry !== value) ?? "Other";
      for (const text of [`not ${value}`, `no ${value}`, `${other} and ${value}`, `${value} or ${other}`, `${other}, ${value}`, `${other}; ${value}`, `${other}\n${value}`, `all but ${value}`, `the ${value}`, "all", "none", ""]) {
        if (known.has(text.toLowerCase().replace(/[\s\-_./]+/gu, ""))) continue;
        assert.equal(mapAllowedValue(text, allowed, meanings), undefined, `${at}: ${JSON.stringify(text)}`);
        traps += 1;
      }
    }
  }
  assert.ok(places.length > 2000 && traps > 80000, `${places.length} places, ${traps} traps`);
});
