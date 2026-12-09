import assert from "node:assert/strict";
import test from "node:test";
import { createPlanningCorpus } from "../dist/src/composition/planning.js";

const entry = { id: "fabric/1", provider: "Fabric", reference_id: "1" };
const resultContract = { responseVariants: [{ lifecycle: { read: { plane: "Fabric", spotultraId: "2", bindings: [{ to: "path.id", from: "body.id" }], result: { plane: "Fabric", spotultraId: "3", bindings: [{ from: "path.id", to: "path.resultId" }] } } } }] };

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

test("planning caches the same pending and rejected form promises and registers only after resolution", async () => {
  const pending = deferred();
  let loads = 0;
  let scans = 0;
  const planning = createPlanningCorpus({ entry: () => entry, list: () => { scans += 1; return []; } }, { resolvedForm: () => { loads += 1; return pending.promise; } }, {});
  assert.equal(loads, 0);
  const first = planning.form(entry.id);
  assert.equal(first, planning.form(entry.id));
  assert.equal(loads, 1);
  assert.deepEqual(planning.results(entry.id), []);
  assert.equal(scans, 1);
  const failure = new Error("compile failed");
  const document = { get slots() { throw failure; } };
  pending.resolve({ resolved: { document, contract: resultContract } });
  await assert.rejects(first, (error) => error === failure);
  assert.equal(first, planning.form(entry.id));
  const results = planning.results(entry.id);
  assert.equal(results, planning.results(entry.id));
  assert.equal(results[0].state_operation, "fabric/2");
  assert.equal(results[0].result_operation, "fabric/3");
  assert.deepEqual(results[0].result_context, [{ input: "path.resultId", from_producer: "body.id" }]);
  assert.equal(scans, 1);
});

test("planning keeps successful form identity and caches failed resolution", async () => {
  let loads = 0;
  const failure = new Error("resolution failed");
  const planning = createPlanningCorpus({ entry: () => entry }, { resolvedForm: async () => { loads += 1; return { resolved: { document: {} } }; } }, {});
  const first = planning.form(entry.id);
  const form = await first;
  assert.equal(first, planning.form(entry.id));
  assert.equal(form, await planning.form(entry.id));
  assert.ok(Object.isFrozen(form));
  assert.equal(loads, 1);
  const failed = createPlanningCorpus({ entry: () => entry }, { resolvedForm: async () => { throw failure; } }, {});
  const rejected = failed.form(entry.id);
  await assert.rejects(rejected, (error) => error === failure);
  assert.equal(rejected, failed.form(entry.id));
});

test("result fallback scans lazily once, deduplicates results, and keeps handovers", () => {
  let scans = 0;
  let reads = 0;
  const result = { operation: "fabric/3", context: [], evidence: "fixture" };
  const state = { operation: "fabric/2", result };
  const source = { produced_by: entry.id, state, handed_over_by: [{ operation: "fabric/4", state }] };
  const planning = createPlanningCorpus({ list: () => { scans += 1; return [entry]; } }, {}, { operation: () => { reads += 1; return { document: { members: [{ source }, { source }] } }; } });
  assert.equal(scans, 0);
  const results = planning.results(entry.id);
  assert.equal(results.length, 1);
  assert.equal(results, planning.results(entry.id));
  assert.deepEqual(planning.results("fabric/4"), results);
  assert.equal(scans, 1);
  assert.equal(reads, 1);
});

test("enum values and choices share a lazy read and cache rejection", async () => {
  const pending = deferred();
  const calls = [];
  const planning = createPlanningCorpus({ readText: (...args) => { calls.push(args); return pending.promise; } });
  assert.equal(calls.length, 0);
  const values = planning.enumValues(1);
  const choices = planning.enumChoices(1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], "enum/1/enum.json");
  pending.resolve(JSON.stringify({ id: 1, type: "string", closed: true, values: ["first"] }));
  assert.deepEqual(await values, ["first"]);
  assert.deepEqual(await choices, { values: ["first"] });
  await planning.enumValues(1);
  assert.equal(calls.length, 1);
  let reads = 0;
  const failure = new Error("enum failed");
  const failed = createPlanningCorpus({ readText: async () => { reads += 1; throw failure; } });
  await assert.rejects(failed.enumValues(2), (error) => error === failure);
  await assert.rejects(failed.enumChoices(2), (error) => error === failure);
  assert.equal(reads, 1);
});
