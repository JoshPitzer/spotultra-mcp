import assert from "node:assert/strict";
import test from "node:test";
import { operationHandlers } from "../dist/src/server/operations.js";
import { corpusRuntime, json, signal } from "./support/corpus.mjs";
import { answered } from "./support/driver.mjs";
import { contractOf, guid, liveOperations, sample, shortMember, valueSourceOf } from "./support/generate.mjs";
import { fakeService } from "./support/service.mjs";

const lists = liveOperations.filter((id) => contractOf(id).method === "GET" && (valueSourceOf(id).lists ?? []).length === 1);
const wrong = "no such member anywhere";

async function inputFor(api, id) {
  const form = await operationHandlers.operation_form(api, { id });
  const input = {};
  for (const slot of form.slots) if (slot.required && !slot.server_owned) input[slot.key] = sample(slot.descriptor, slot.name);
  return { form, base: { id, operation_sha256: form.operation_sha256, input } };
}

test("on a single call, select takes a member by its name within a record, by its name within the response and by its full address, and a name that selects nothing is refused before any request, naming what can be selected; for every list of the corpus", async (t) => {
  const calls = [];
  const service = fakeService(calls);
  const api = await corpusRuntime(t, service);
  const counts = { lists: 0, short: 0 };
  for (const id of lists) {
    const { form, base } = await inputFor(api, id);
    const records = valueSourceOf(id).lists[0].records;
    const full = form.selectable_response_paths.find((path) => path.startsWith(`${records}.`) && !shortMember(records, path).includes("["));
    if (full === undefined) continue;
    const plain = await operationHandlers.operation_call(api, base, signal);
    if (plain.code !== undefined) continue;
    counts.lists += 1;
    for (const tool of ["operation_call", "operation_send"]) {
      calls.length = 0;
      const refused = await operationHandlers[tool](api, { ...base, select: [wrong] }, signal);
      assert.equal(refused.code, "path_not_selectable", `${id} ${tool}`);
      assert.equal(calls.length, 0, `${id} ${tool}: nothing is sent for a name that selects nothing`);
      assert.deepEqual(refused.not_selectable, [wrong]);
      assert.ok(refused.selectable.includes(full) && refused.selectable_total === form.selectable_response_paths.length, id);
    }
    const composed = await operationHandlers.operation_compose(api, { ...base, select: [wrong] }, signal);
    assert.equal(composed.code, "path_not_selectable", id);
    const byAddress = await operationHandlers.operation_call(api, { ...base, select: [full] }, signal);
    assert.equal(byAddress.code, undefined, `${id}: ${JSON.stringify(byAddress.diagnostic)}`);
    const short = shortMember(records, full);
    for (const name of [short, full.slice("response:".length)]) {
      const byName = await operationHandlers.operation_call(api, { ...base, select: [name] }, signal);
      assert.equal(byName.code, undefined, `${id} ${name}: ${JSON.stringify(byName.reason ?? byName.diagnostic)}`);
      assert.deepEqual(byName.response.data, byAddress.response.data, `${id} ${name}`);
      const stored = await operationHandlers.operation_result(api, { result: plain.result, select: [name] }, signal);
      assert.deepEqual(stored.response.data, byAddress.response.data, `${id} ${name} from the saved result`);
    }
    assert.notEqual(JSON.stringify(byAddress.response.data), "{}", id);
    const none = await operationHandlers.operation_result(api, { result: plain.result, select: [wrong] }, signal);
    assert.equal(none.code, "path_not_selectable", id);
    counts.short += 1;
  }
  t.diagnostic(JSON.stringify(counts));
  assert.ok(counts.short >= 130, JSON.stringify(counts));
});

test("in a run, select takes a member by its short name or its full address and returns it in every record, and a name no goal returns stops the run before any read; for every list a run can read", async (t) => {
  const calls = [];
  const api = await corpusRuntime(t, fakeService(calls));
  let proven = 0;
  for (const id of lists) {
    const records = valueSourceOf(id).lists[0].records;
    const form = await operationHandlers.operation_form(api, { id });
    const full = form.selectable_response_paths.find((path) => path.startsWith(`${records}.`) && !/[.[]/u.test(shortMember(records, path)));
    if (full === undefined) continue;
    let made;
    try { made = await answered(api, [id], { set: false }); } catch { continue; }
    if (made.refusal !== undefined || !made.plan.runnable) continue;
    const start = { plan_sha256: made.plan.plan_sha256, goal: made.goal, answers: made.answers };
    const whole = await operationHandlers.operation_run(api, start, signal);
    if (whole.status !== "completed" || !Array.isArray(whole.result?.records) || whole.result.records.length === 0) continue;
    const short = shortMember(records, full);
    if (whole.result.records[0][short] === undefined) continue;
    for (const name of [short, full]) {
      const run = await operationHandlers.operation_run(api, { ...start, select: [name] }, signal);
      assert.equal(run.status, "completed", `${id} ${name}: ${JSON.stringify(run.stop)}`);
      assert.deepEqual(run.result.records, whole.result.records.map((record) => ({ [short]: record[short] })), `${id} ${name}`);
    }
    calls.length = 0;
    await assert.rejects(operationHandlers.operation_run(api, { ...start, select: [wrong] }, signal), (error) => error.code === "run_select_invalid" && error.message.includes(JSON.stringify(wrong)) && error.message.includes(full), id);
    assert.equal(calls.length, 0, `${id}: nothing is read for a name that selects nothing`);
    proven += 1;
  }
  t.diagnostic(`${proven} lists proven`);
  assert.ok(proven >= 100, `${proven} proven`);
});

test("a match on a single call looks at every record of a page that was read whole, however long the page", async (t) => {
  const paged = lists.filter((id) => contractOf(id).response.variants.some((variant) => variant.status === 200 && variant.pagination !== undefined));
  const state = { key: undefined };
  const generated = fakeService();
  const api = await corpusRuntime(t, async (url, init) => {
    const reply = await generated(url, init);
    const body = await reply.json();
    if (state.key === undefined || !Array.isArray(body?.[state.key]) || typeof body[state.key][0]?.id !== "string") return json(body, reply.status);
    body[state.key] = Array.from({ length: 294 }, (_, index) => ({ ...body[state.key][0], id: guid(index + 1) }));
    return json(body, reply.status);
  });
  let proven = 0;
  for (const id of paged) {
    const list = valueSourceOf(id).lists[0];
    const key = list.records.replace(/^response:/u, "").replace(/\[\]$/u, "");
    if (key.includes(".")) continue;
    const { form, base } = await inputFor(api, id);
    const path = `${list.records}.id`;
    if (!form.selectable_response_paths.includes(path)) continue;
    state.key = undefined;
    if ((await operationHandlers.operation_call(api, base, signal)).code !== undefined) continue;
    state.key = key;
    const found = await operationHandlers.operation_call(api, { ...base, match: { path, equals: guid(251) } }, signal);
    if (found.code === "invalid_projection_request") continue;
    assert.equal(found.code, undefined, `${id}: ${JSON.stringify(found.reason ?? found.diagnostic)}`);
    assert.deepEqual([found.response.match_outcome, found.response.scan_complete], ["unique", true], `${id}: ${JSON.stringify(found.response).slice(0, 300)}`);
    proven += 1;
  }
  t.diagnostic(`${proven} paged lists proven`);
  assert.ok(proven >= 20, `${proven} paged lists proven`);
});

test("a call that needs the directory lookup, when it is not enabled, says so, says where to see how it is enabled, and sends nothing; for every operation that reads the directory", async (t) => {
  const calls = [];
  const api = await corpusRuntime(t, fakeService(calls));
  const directory = liveOperations.filter((id) => id.startsWith("microsoft-graph/") && contractOf(id).method === "GET");
  assert.ok(directory.length >= 3, `${directory.length} operations read the directory`);
  for (const id of directory) {
    const { base } = await inputFor(api, id);
    const refused = await operationHandlers.operation_call(api, base, signal);
    assert.equal(refused.code, "directory_lookup_not_enabled", id);
    assert.match(refused.reason, /directory lookup is not enabled.*nothing was sent.*spotultra_status.*directory_lookup.*object ID/u, id);
    assert.equal(refused.requests_attempted, 0, id);
  }
  assert.equal(calls.length, 0);
});
