import assert from "node:assert/strict";
import test from "node:test";
import { createRunner } from "./support/runtime.mjs";
import { createRunStore } from "../dist/src/runs/index.js";
import { completed, context, fakeInvoker, listHandlers, planningCorpus, workspaces } from "./fixtures/chains.mjs";
import { confirmedRun } from "./support/runs.mjs";

const signal = new AbortController().signal;
const download = { path: "/downloads/file.bin", filename: "file.bin", media_type: "application/octet-stream", sha256: "0", bytes: 3 };
const returned = (data, extra = {}, response = {}) => completed(data, { result: { response: { data, ...response }, ...extra } });

function setup(handlers, change = (corpus) => corpus) {
  const corpus = change(planningCorpus());
  const invoker = fakeInvoker(listHandlers(handlers));
  const runner = createRunner({ corpus, invoker, store: createRunStore(), sleep: async () => {}, wait: async () => {} });
  return { runner, call: (request) => runner.handle(request, context, signal) };
}

const twoReads = { goal: { operations: ["fabric/60", "fabric/60"] }, answers: {} };

for (const [kind, first, shown] of [
  ["an object", returned({ id: "one", size: 1 }), { total: 1, records: [{ id: "one", size: 1 }] }],
  ["a text", returned("plain"), { total: 1, records: ["plain"] }],
  ["a file", completed(null, { result: { download } }), { download }],
  ["a cut reply", returned({ id: "one" }, { download }, { truncated: true }), { total: 1, records: [{ id: "one" }], truncated: true, download }],
  ["no body", completed(null, { result: { response: { data: null } } }), undefined],
]) {
  test(`a run of several operations returns what each step returned: ${kind}`, async () => {
    const { runner, call } = setup({ "fabric/60": (_values, count) => count === 1 ? first : returned({ id: "two" }) });
    const done = await confirmedRun(runner, twoReads, context, signal);
    assert.equal(done.status, "completed", JSON.stringify(done));
    assert.deepEqual(done.goal_results, { ...(shown === undefined ? {} : { g1: shown }), g2: { total: 1, records: [{ id: "two" }] } });
    assert.deepEqual((await call({ run_id: done.run_id, status: true })).goal_results, done.goal_results);
  });
}

test("a run of several writes returns the records they made, once it ends", async () => {
  const { runner, call } = setup({ "fabric/8": () => returned({ id: "made-1" }), "fabric/20": () => returned({ id: "made-2" }) });
  const request = { goal: { operations: ["fabric/8", "fabric/20"] }, answers: { "g1/body:displayName": { value: "P" }, "g2/body:displayName": { value: "W" } } };
  const waiting = await call(request);
  assert.equal(waiting.status, "needs_confirmation", JSON.stringify(waiting));
  assert.equal(waiting.goal_results, undefined);
  const done = await confirmedRun(runner, request, context, signal);
  assert.equal(done.status, "completed", JSON.stringify(done));
  assert.deepEqual(done.goal_results, { g1: { total: 1, records: [{ id: "made-1" }] }, g2: { total: 1, records: [{ id: "made-2" }] } });
});

test("a run says what to know about its operations before the approval and not again after it", async () => {
  const noted = (corpus) => ({ ...corpus, operation: (id) => ({ ...corpus.operation(id), ...(id === "fabric/8" ? { note: "Permanent: it cannot be restored." } : {}) }) });
  const { runner, call } = setup({ "fabric/8": () => returned({ id: "made-1" }) }, noted);
  const request = { goal: { operations: ["fabric/8"] }, answers: { "g1/body:displayName": { value: "P" } } };
  const waiting = await call(request);
  assert.equal(waiting.status, "needs_confirmation", JSON.stringify(waiting));
  assert.deepEqual(waiting.notes, ["g1: Permanent: it cannot be restored."]);
  const done = await confirmedRun(runner, request, context, signal);
  assert.equal(done.status, "completed", JSON.stringify(done));
  assert.equal(done.notes, undefined);
});

test("a failed run names the work it was following", async () => {
  const located = { "path:jobInstanceId": "run-7" };
  const { runner } = setup({ "fabric/60": () => ({ status: "failed", sent: true, http_status: 200, located, result: { operation_error: { error_code: "UserError", message: "It failed." } } }) });
  const done = await confirmedRun(runner, { goal: { operations: ["fabric/60"] }, answers: {} }, context, signal);
  assert.equal(done.status, "failed", JSON.stringify(done));
  assert.deepEqual(done.outcome.failures.map((failure) => failure.located), [located]);
});

test("a run that stops after a step completed still returns what that step returned", async () => {
  const { runner } = setup({ "fabric/60": (_values, count) => count === 1 ? returned({ id: "one" }) : { status: "failed", sent: true, http_status: 400, error: { code: "api_error_response" } } });
  const done = await confirmedRun(runner, twoReads, context, signal);
  assert.notEqual(done.status, "completed");
  assert.deepEqual(done.goal_results, { g1: { total: 1, records: [{ id: "one" }] } });
});

test("a list step returns its records a page at a time, and a run of one operation keeps its result", async () => {
  const { runner } = setup({ "fabric/60": () => returned({ id: "one" }) });
  const done = await confirmedRun(runner, { goal: { operations: ["fabric/1", "fabric/60"] }, answers: {} }, context, signal);
  assert.equal(done.status, "completed", JSON.stringify(done));
  assert.equal(done.goal_results.g1.total, workspaces.length);
  assert.deepEqual(done.goal_results.g1.records.map((record) => record.id), workspaces.map((record) => record.id));
  const single = await confirmedRun(runner, { goal: { operations: ["fabric/60"] }, answers: {} }, context, signal);
  assert.equal(single.goal_results, undefined);
  assert.deepEqual(single.result.response.data, { id: "one" });
});
