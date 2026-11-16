import assert from "node:assert/strict";
import test from "node:test";
import { operationHandlers } from "../dist/src/server/operations.js";
import { corpusRuntime, json, signal } from "./support/corpus.mjs";
import { contractOf, liveOperations, valueSourceOf } from "./support/generate.mjs";
import { fakeService } from "./support/service.mjs";

const plain = liveOperations.filter((id) => {
  const contract = contractOf(id);
  const lists = valueSourceOf(id).lists ?? [];
  const needed = ["path_parameters", "query_parameters", "header_parameters"].flatMap((section) => contract[section]?.members ?? []).filter((member) => member.required && member.fixed_value === undefined);
  return contract.method === "GET" && lists.length === 1 && /^response:[A-Za-z]+\[\]$/u.test(lists[0].records) && needed.length === 0 && contract.body === undefined;
});

test("a reply that holds fewer records than the list has says how many there are and how to read the rest: in a single call, in a result page and in a run's list goal, for every plain list of the corpus", async (t) => {
  const state = { size: 0 };
  const service = fakeService();
  const api = await corpusRuntime(t, async (url, init) => {
    const reply = await service(url, init);
    const body = await reply.json();
    const key = Object.keys(body).find((name) => Array.isArray(body[name]));
    if (key === undefined || body[key].length === 0) return json(body, reply.status);
    const first = body[key][0];
    return json({ [key]: Array.from({ length: state.size }, (_, index) => ({ ...first, ...(typeof first.id === "string" ? { id: `record-${index}` } : {}) })) }, reply.status);
  });
  assert.ok(plain.length >= 20, `${plain.length} lists need no input`);
  const counts = { lists: 0, checks: 0 };
  for (const id of plain) {
    const form = await operationHandlers.operation_form(api, { id });
    state.size = 3;
    const probe = await operationHandlers.operation_call(api, { id, operation_sha256: form.operation_sha256, input: {} }, signal);
    if (probe.items?.total !== 3) continue;
    counts.lists += 1;
    for (const size of [49, 50, 51, 100, 101, 294]) {
      state.size = size;
      const called = await operationHandlers.operation_call(api, { id, operation_sha256: form.operation_sha256, input: {} }, signal);
      assert.equal(called.items.total, size, `${id} call of ${size}`);
      assert.ok(called.items.returned <= size);
      if (called.items.returned < size) assert.match(called.next_step, new RegExp(`holds ${called.items.returned} of ${size} items`, "u"), `${id} call of ${size}`);
      const page = await operationHandlers.operation_result(api, { result: called.result, offset: size - 1 }, signal);
      assert.deepEqual([page.items.total, page.items.returned, page.items.next_offset], [size, 1, undefined], `${id} result of ${size}`);
      const first = await operationHandlers.operation_result(api, { result: called.result, max_items: 10 }, signal);
      assert.ok(first.items.returned >= 1 && first.items.returned <= 10 && first.items.next_offset === first.items.returned, `${id} result of ${size}: ${JSON.stringify(first.items)}`);
      const goal = { operations: [id], need: { said: "list them" } };
      const plan = await operationHandlers.operation_plan(api, { goal, answers: {} });
      if (!plan.runnable) continue;
      const run = await operationHandlers.operation_run(api, { plan_sha256: plan.plan_sha256, goal, answers: {} }, signal);
      assert.equal(run.status, "completed", `${id}: ${JSON.stringify(run.stop)}`);
      assert.equal(run.result.total, size, `${id} run of ${size}`);
      if (run.result.records.length < size) {
        assert.equal(run.result.records_listed, run.result.records.length, `${id} run of ${size}`);
        assert.match(run.result.rest, new RegExp(`first ${run.result.records.length} of ${size} records`, "u"));
        const rest = await operationHandlers.operation_run(api, { run_id: run.run_id, read: { step: "g1", offset: run.result.records.length, limit: 100 } }, signal);
        assert.equal(rest.total, size, `${id} read of ${size}`);
        assert.equal(rest.records.length, Math.min(size - run.result.records.length, 100), `${id} read of ${size}`);
      } else assert.equal(run.result.rest, undefined, `${id} run of ${size}`);
      counts.checks += 1;
    }
  }
  assert.ok(counts.lists >= 15 && counts.checks >= 60, JSON.stringify(counts));
});

test("a run's list goal returns only the members select names", async (t) => {
  const api = await corpusRuntime(t, fakeService());
  let single = 0;
  for (const id of plain.slice(0, 12)) {
    const list = valueSourceOf(id).lists[0];
    const member = (contractOf(id).response.variants[0].members ?? []).find((candidate) => candidate.name === list.records.slice("response:".length, -2))?.items?.members?.find((candidate) => candidate.type === "string" && !candidate.name.includes("."));
    if (member === undefined) continue;
    const goal = { operations: [id], need: { said: "list them" } };
    const plan = await operationHandlers.operation_plan(api, { goal, answers: {} });
    if (!plan.runnable) continue;
    const run = await operationHandlers.operation_run(api, { plan_sha256: plan.plan_sha256, goal, answers: {}, select: [`${list.records}.${member.name}`] }, signal);
    assert.equal(run.status, "completed", id);
    for (const record of run.result.records) assert.deepEqual(Object.keys(record), [member.name], id);
    single += 1;
  }
  assert.ok(single >= 5, String(single));
});

test("a run's read goal for one record returns only the members select names, for every such read that needs no more than generated IDs", async (t) => {
  const { answered } = await import("./support/driver.mjs");
  const api = await corpusRuntime(t, fakeService());
  const reads = liveOperations.filter((id) => { const contract = contractOf(id); const variant = contract.response.variants.find((entry) => entry.status === 200); return contract.method === "GET" && (valueSourceOf(id).lists ?? []).length === 0 && variant?.root?.type === "object" && (variant.members ?? []).filter((member) => member.type === "string" && member.always_present === true && !member.name.includes(".")).length >= 1; });
  let checked = 0;
  for (const id of reads) {
    if (checked >= 40) break;
    const member = contractOf(id).response.variants.find((entry) => entry.status === 200).members.find((candidate) => candidate.type === "string" && candidate.always_present === true && !candidate.name.includes("."));
    let made;
    try { made = await answered(api, [id], { set: false }); } catch { continue; }
    if (made.refusal !== undefined || !made.plan.runnable) continue;
    const run = await operationHandlers.operation_run(api, { plan_sha256: made.plan.plan_sha256, goal: made.goal, answers: made.answers, select: [`response:${member.name}`] }, signal);
    if (run.status !== "completed" || run.result?.response?.data === undefined) continue;
    assert.deepEqual(Object.keys(run.result.response.data), [member.name], id);
    checked += 1;
  }
  assert.ok(checked >= 30, `${checked} of ${reads.length} single-record reads checked`);
});
