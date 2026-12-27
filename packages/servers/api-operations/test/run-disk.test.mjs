import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildPlan, parsePlanRequest } from "../dist/src/planning/index.js";
import { createRunner } from "./support/runtime.mjs";
import { createRunDisk, createRunStore } from "../dist/src/runs/index.js";
import { expiresAt } from "../dist/src/runs/lifetime.js";
import { removeExpired } from "../dist/src/runs/retention.js";
import { completed, context, fakeInvoker, listHandlers, otherContext, planningCorpus, stages } from "./fixtures/chains.mjs";
import { candidateRows, defaultedRows, itemRows, runQuestions, tableRows, targetRows, writeRows, running } from "./support/runs.mjs";

const signal = new AbortController().signal;
const limits = JSON.parse(await readFile(new URL("../config/runs/limits.json", import.meta.url), "utf8"));
const disk = JSON.parse(await readFile(new URL("../config/runs/disk.json", import.meta.url), "utf8"));
const reports = [{ id: "m-0", name: "Report 0" }, { id: "m-1", name: "Report 1" }];
const deleteGoal = { operations: ["power-bi/12"] };
const deleteAll = {
  "g1/path_parameters:groupId": { match: { name: "ABC" } },
  "g1/path_parameters:reportId": { set: "all" },
};

function gate() {
  let open;
  const opened = new Promise((resolve) => { open = resolve; });
  return { opened, open };
}

async function folder(t) {
  const root = await mkdtemp(join(tmpdir(), "run-disk-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function setup(t, { now, handlers = {} } = {}) {
  const root = await folder(t);
  const runs = createRunDisk(root);
  const corpus = planningCorpus();
  const invoker = fakeInvoker(listHandlers({ "power-bi/11": () => completed({ value: reports }), "power-bi/12": () => completed(null), ...handlers }));
  const removals = [];
  const store = createRunStore(now, (id) => { removals.push(runs.remove(id, (now ?? Date.now)())); });
  const runner = createRunner({ corpus, invoker, store, disk: runs, sleep: async () => {}, wait: async () => {}, ...(now === undefined ? {} : { now }) });
  async function start(answers = deleteAll) {
    await buildPlan(corpus, parsePlanRequest({ goal: deleteGoal, answers }));
    return runner.handle({ goal: deleteGoal, answers }, context, signal);
  }
  const call = (request) => runner.handle(request, context, signal);
  return { root, runs, removals, invoker, runner, start, call };
}

async function lines(root, id) {
  const content = await readFile(join(root, id, disk.progress_file), "utf8").catch(() => "");
  return content.trim().split(disk.line_end).filter((line) => line.length > 0).map((line) => JSON.parse(line));
}

async function record(root, id) {
  return JSON.parse(await readFile(join(root, id, disk.run_file), "utf8"));
}

test("each write's line is on disk before the write is sent, each settled step follows it, and run.json follows the run's status", async (t) => {
  let seen;
  const { root, invoker, runner, start, call } = await setup(t);
  const send = invoker.send;
  invoker.send = async (entry, as, cut) => {
    if (entry.display?.body?.["path:reportId"] !== undefined) seen = (await lines(root, started.run_id)).at(-1);
    return send(entry, as, cut);
  };
  const started = await start();
  assert.equal((await record(root, started.run_id)).status, running);
  await runner.idle();
  const waiting = await call({ run_id: started.run_id, status: true });
  const stored = await record(root, started.run_id);
  assert.deepEqual([stored.status, typeof stored.plan_sha256, stored.goal, typeof stored.stopped_at], ["needs_confirmation", "string", deleteGoal, "number"]);
  assert.ok((await readdir(join(root, started.run_id, disk.reads_folder))).length > 0);
  await call({ run_id: started.run_id, confirm: waiting.confirmation.digest });
  await runner.idle();
  assert.equal(seen.event, disk.events.sending);
  const written = (await lines(root, started.run_id)).filter((line) => line.step === "g1");
  assert.deepEqual(written.map((line) => [line.event, line.item]), [[disk.events.sending, 0], [disk.events.settled, 0], [disk.events.sending, 1], [disk.events.settled, 1]]);
  assert.match(written[0].sha256, /^[a-f0-9]{64}$/u);
  assert.equal(written[1].result.outcome, "completed");
  assert.equal(written[1].result.continuation, undefined);
  assert.equal((await record(root, started.run_id)).status, "completed");
});

test("the tokens a run gives out are written with what each refers to", async (t) => {
  const { root, runner, start, call } = await setup(t);
  const started = await start({ ...deleteAll, "g1/path_parameters:groupId": { match: { name: "ABD" } } });
  await runner.idle();
  const asked = await call({ run_id: started.run_id, status: true });
  assert.equal(asked.status, "needs_answer");
  const tokens = JSON.parse(await readFile(join(root, started.run_id, disk.tokens_file), "utf8"));
  const candidates = candidateRows(asked);
  assert.ok(candidates.length > 0);
  for (const candidate of candidates) assert.equal(tokens[candidate.token].name, candidate.name);
  assert.deepEqual((await record(root, started.run_id)).questions.map((question) => [question.ref, question.note]), runQuestions(asked).map((question) => [question.ref, question.ask]));
});

test("unloading preserves unfinished checkpoints and expiry cleanup removes only finished runs past retention", async (t) => {
  let time = 0;
  const { root, runs, removals, runner, start } = await setup(t, { now: () => time });
  const first = await start();
  await runner.idle();
  for (let count = 1; count < limits.run_cache_target; count += 1) await start();
  await runner.idle();
  assert.ok((await readdir(root)).includes(first.run_id));
  await start();
  await runner.idle();
  await Promise.all(removals);
  assert.ok((await readdir(root)).includes(first.run_id));
  const held = await readdir(root);
  assert.equal(held.length, limits.run_cache_target + 1);
  time += limits.finished_run_ttl_ms;
  await removeExpired(runs, time);
  assert.deepEqual(await readdir(root), held);
  const id = held[0];
  await runner.handle({ run_id: id, cancel: true }, context, signal);
  await removeExpired(runs, time + limits.finished_run_ttl_ms - 1);
  assert.ok((await readdir(root)).includes(id));
  await removeExpired(runs, time + limits.finished_run_ttl_ms);
  assert.equal((await readdir(root)).includes(id), false);
  assert.equal((await readdir(root)).length, limits.run_cache_target);
});

test("disk-backed admission allows more than 32 busy runs and reuses a concurrent start token", async (t) => {
  const root = await folder(t);
  const held = gate();
  const invoker = fakeInvoker(listHandlers({
    "power-bi/11": async () => { await held.opened; return completed({ value: reports }); },
    "power-bi/12": () => completed(null),
  }));
  const server = await instance(root, invoker);
  const start = (token) => server.start(deleteGoal, deleteAll, { start_token: token });
  try {
    const twins = await Promise.all([start("same"), start("same")]);
    assert.equal(twins[0].run_id, twins[1].run_id);
    const runs = [twins[0]];
    for (let i = 1; i < 40; ++i) runs.push(await start("busy-" + i));
    assert.equal(new Set(runs.map((run) => run.run_id)).size, 40);
    for (const run of runs) assert.equal((await server.call({ run_id: run.run_id, status: true })).status, running);
    held.open();
    await server.runner.idle();
    assert.equal((await readdir(root)).length, 40);
    for (const run of runs) assert.equal((await record(root, run.run_id)).status, "needs_confirmation");
    assert.equal(sentTo(invoker, "power-bi/12").length, 0);
  } finally {
    held.open();
    await shutDown(server);
  }
});

test("a still-live server can release a saved review for another server without releasing an active write", async (t) => {
  const root = await folder(t);
  const invoker = fakeInvoker(listHandlers({ "power-bi/11": () => completed({ value: reports }), "power-bi/12": () => completed(null) }));
  const first = await instance(root, invoker);
  const work = await first.start(deleteGoal, deleteAll, { start_token: "take-up" });
  await first.runner.idle();
  const review = await first.call({ run_id: work.run_id, status: true });
  for (let i = 0; i < limits.run_cache_target; ++i) await first.start();
  await first.runner.idle();
  const second = await instance(root, invoker);
  const reopened = await second.start(deleteGoal, deleteAll, { start_token: "take-up" });
  assert.equal(reopened.run_id, work.run_id);
  await second.call({ run_id: work.run_id, status: true });
  await second.runner.idle();
  const fresh = await second.call({ run_id: work.run_id, status: true });
  assert.equal(fresh.status, "needs_confirmation");
  assert.notEqual(fresh.confirmation.digest, review.confirmation.digest);
  await assert.rejects(first.call({ run_id: work.run_id, status: true }), { code: "run_held_elsewhere" });
  await assert.rejects(second.call({ run_id: work.run_id, confirm: review.confirmation.digest }), { code: "confirmation_mismatch" });
  assert.equal(sentTo(invoker, "power-bi/12").length, 0);
  await shutDown(second);
  await shutDown(first);
});

test("closing the server while a run works leaves it recorded as running", async (t) => {
  const { root, invoker, runner, start } = await setup(t);
  hanging(invoker, () => true);
  const started = await start();
  runner.close();
  await runner.idle();
  assert.equal((await record(root, started.run_id)).status, running);
});

async function instance(root, invoker, now) {
  const runs = createRunDisk(root);
  const kept = await removeExpired(runs, (now ?? Date.now)());
  const corpus = planningCorpus();
  const store = createRunStore(now, (id) => { void runs.remove(id, (now ?? Date.now)()); });
  for (const entry of kept) store.known(entry.run_id, entry.owner, expiresAt(entry), entry.start_token);
  const runner = createRunner({ corpus, invoker, store, disk: runs, sleep: async () => {}, wait: async () => {}, ...(now === undefined ? {} : { now }) });
  async function start(goal = deleteGoal, answers = deleteAll, extra = {}, as = context) {
    await buildPlan(corpus, parsePlanRequest({ goal, answers }));
    return runner.handle({ goal, answers, ...extra }, as, signal);
  }
  const call = (request, as = context) => runner.handle(request, as, signal);
  return { runs, runner, start, call };
}

async function shutDown(server) {
  server.runner.close();
  await server.runner.idle();
  await server.runs.releaseAll();
}

function hanging(invoker, when) {
  const send = invoker.send;
  invoker.send = async (entry, as, cut) => {
    if (!when(entry)) return send(entry, as, cut);
    return new Promise((_, reject) => {
      if (cut.aborted) reject(cut.reason);
      else cut.addEventListener("abort", () => reject(cut.reason), { once: true });
    });
  };
  return () => { invoker.send = send; };
}

function sentTo(invoker, id) {
  return invoker.sent.filter((entry) => entry.id === id);
}

test("a run that was working when the server ended is taken up by a new server's first status call, reads again only the list it had not finished, and finishes", async (t) => {
  const root = await folder(t);
  const invoker = fakeInvoker(listHandlers({ "power-bi/11": () => completed({ value: reports }), "power-bi/12": () => completed(null) }));
  const first = await instance(root, invoker);
  const restore = hanging(invoker, (entry) => entry.composed?.id === "11" || entry.display?.url?.includes("/reports") && entry.display?.method === "GET");
  const started = await first.start(deleteGoal, deleteAll, { start_token: "t1" });
  await new Promise((resolve) => setImmediate(resolve));
  first.runner.close();
  await first.runner.idle();
  restore();
  assert.equal((await record(root, started.run_id)).status, running);
  const listsRead = invoker.sent.length;
  await shutDown(first);
  const second = await instance(root, invoker);
  assert.equal((await second.start(deleteGoal, deleteAll, { start_token: "t1" })).run_id, started.run_id);
  const taken = await second.call({ run_id: started.run_id, status: true });
  assert.equal(taken.status, running);
  await second.runner.idle();
  const waiting = await second.call({ run_id: started.run_id, status: true });
  assert.equal(waiting.status, "needs_confirmation", JSON.stringify(waiting.error));
  assert.equal(invoker.sent.slice(listsRead).every((entry) => entry.id === "power-bi/11"), true);
  await second.call({ run_id: started.run_id, confirm: waiting.confirmation.digest });
  await second.runner.idle();
  assert.equal((await second.call({ run_id: started.run_id, status: true })).status, "completed");
  assert.deepEqual(sentTo(invoker, "power-bi/12").map((entry) => entry.values["path:reportId"]), reports.map((report) => report.id));
});

test("a write that was being sent when the server ended is reported as uncertain by the new server and never sent again, and the writes before it stay done", async (t) => {
  const root = await folder(t);
  const invoker = fakeInvoker(listHandlers({ "power-bi/11": () => completed({ value: reports }), "power-bi/12": () => completed(null) }));
  const first = await instance(root, invoker);
  const started = await first.start();
  await first.runner.idle();
  const waiting = await first.call({ run_id: started.run_id, status: true });
  const restore = hanging(invoker, (entry) => entry.display?.body?.["path:reportId"] === "m-1");
  await first.call({ run_id: started.run_id, confirm: waiting.confirmation.digest });
  while ((await lines(root, started.run_id)).filter((line) => line.event === disk.events.sending).length < 2) await new Promise((resolve) => setTimeout(resolve, 5));
  first.runner.close();
  await first.runner.idle();
  restore();
  await first.runs.releaseAll();
  const second = await instance(root, invoker);
  const stopped = await second.call({ run_id: started.run_id, status: true });
  assert.deepEqual([stopped.status, stopped.error.code], ["stopped", limits.uncertain_reason]);
  await second.runner.idle();
  assert.deepEqual(sentTo(invoker, "power-bi/12").map((entry) => entry.values["path:reportId"]), ["m-0"]);
  const items = await second.call({ run_id: started.run_id, read: { items: true } });
  assert.deepEqual(items.items.map((item) => item.outcomes.g1), ["completed", "uncertain"]);
  await assert.rejects(second.call({ run_id: started.run_id, continue: true }), { code: "run_not_waiting" });
});

test("a run that waited for its confirmation when the server ended builds a new one on the new server, and one that waited for an answer still asks it", async (t) => {
  const root = await folder(t);
  const invoker = fakeInvoker(listHandlers({ "power-bi/11": () => completed({ value: reports }), "power-bi/12": () => completed(null) }));
  const first = await instance(root, invoker);
  const started = await first.start();
  const asked = await first.start(deleteGoal, { ...deleteAll, "g1/path_parameters:groupId": { match: { name: "ABD" } } });
  await first.runner.idle();
  const before = await first.call({ run_id: started.run_id, status: true });
  const question = await first.call({ run_id: asked.run_id, status: true });
  await shutDown(first);
  const second = await instance(root, invoker);
  assert.equal((await second.call({ run_id: started.run_id, status: true })).status, running);
  await second.runner.idle();
  const renewed = await second.call({ run_id: started.run_id, status: true });
  assert.equal(renewed.status, "needs_confirmation");
  assert.equal(writeRows(renewed).length, writeRows(before).length);
  await assert.rejects(second.call({ run_id: started.run_id, confirm: "0".repeat(64) }), { code: "confirmation_mismatch" });
  const reasked = await second.call({ run_id: asked.run_id, status: true });
  assert.equal(reasked.status, "needs_answer");
  const said = (view) => runQuestions(view).map((entry) => [entry.ref, entry.ask, candidateRows(view, entry.ref).map((candidate) => candidate.name)]);
  assert.deepEqual(said(reasked), said(question));
  const answered = await second.call({ run_id: asked.run_id, answers: { "g1/path_parameters:groupId": deleteAll["g1/path_parameters:groupId"] } });
  assert.equal(answered.status, running);
  await second.runner.idle();
  assert.equal((await second.call({ run_id: asked.run_id, status: true })).status, "needs_confirmation");
  assert.equal(sentTo(invoker, "power-bi/12").length, 0);
});

for (const previouslyOfferedNone of [false, true]) {
  const source = previouslyOfferedNone ? "a saved question that offered zero candidates" : "a saved preview";
  test(`a corrected ID after restart resolves a late choice from ${source}`, async (t) => {
    const root = await folder(t);
    const records = Array.from({ length: 24 }, (_, i) => ({ id: `row-${i}`, displayName: `Record ${i}` }));
    const invoker = fakeInvoker(listHandlers({ "fabric/8": () => completed({ id: "p-new" }), "fabric/9": () => completed({ value: records }), "fabric/10": () => completed(null) }));
    const first = await instance(root, invoker);
    const ref = "g2/path_parameters:stageId";
    const initial = await first.start({ operations: ["fabric/8", "fabric/10"] }, {
      "g1/body:displayName": { value: "Release" },
      "g2/body:workspaceId": { match: { displayName: "ABC" } },
      [ref]: { match: { displayName: "Staging" } },
    });
    const request = { run_id: initial.run_id };
    assert.equal((await first.call({ ...request, confirm: initial.confirmation.digest })).status, "needs_answer");
    await shutDown(first);
    if (previouslyOfferedNone) {
      const saved = await record(root, initial.run_id);
      const question = saved.questions[0];
      delete question.lookup;
      question.answer_forms = { match: ["displayName"], token: false };
      question.facts = { list_complete: true, records_read: records.length, read: { step: ref } };
      await writeFile(join(root, initial.run_id, disk.run_file), JSON.stringify(saved));
    }
    const second = await instance(root, invoker);
    assert.equal((await second.call({ ...request, read: { choices: true } })).candidates.at(-1).id, "row-23");
    const picked = await second.call({ ...request, answers: { [ref]: { id: "row-23" } } });
    assert.equal(picked.status, "needs_confirmation");
    assert.equal(writeRows(picked)[0].body["path:stageId"], "row-23");
    assert.equal((await second.call({ ...request, confirm: picked.confirmation.digest })).status, "completed");
    for (const id of ["fabric/8", "fabric/9", "fabric/10"]) assert.equal(sentTo(invoker, id).length, 1);
    await shutDown(second);
  });
}

test("the person's pick after a write is kept on disk, so the new server goes on with it, asks only for a new confirmation and sends nothing twice", async (t) => {
  const root = await folder(t);
  const invoker = fakeInvoker(listHandlers({ "fabric/8": () => completed({ id: "p-new", displayName: "Release" }), "fabric/9": () => completed({ value: stages }), "fabric/10": () => completed(null) }));
  const first = await instance(root, invoker);
  const goal = { operations: ["fabric/8", "fabric/10"] };
  const answers = {
    "g1/body:displayName": { value: "Release" },
    "g2/body:workspaceId": { match: { displayName: "ABC" } },
    "g2/path_parameters:stageId": { match: { displayName: "Staging" } },
  };
  const pending = await first.start(goal, answers);
  const asked = await first.call({ run_id: pending.run_id, confirm: pending.confirmation.digest });
  assert.equal(asked.status, "needs_answer");
  const token = candidateRows(asked)[1].token;
  const chosen = await first.call({ run_id: pending.run_id, answers: { "g2/path_parameters:stageId": { token } } });
  assert.equal(chosen.status, "needs_confirmation");
  await shutDown(first);
  const second = await instance(root, invoker);
  const renewed = await second.call({ run_id: pending.run_id, status: true });
  assert.equal(renewed.status, "needs_confirmation", JSON.stringify(renewed.error));
  assert.equal(writeRows(renewed)[0].body["path:stageId"], "st-test");
  const done = await second.call({ run_id: pending.run_id, confirm: renewed.confirmation.digest });
  assert.equal(done.status, "completed");
  assert.equal(sentTo(invoker, "fabric/8").length, 1);
  assert.equal(sentTo(invoker, "fabric/10").length, 1);
});

test("a run's folder is read only for its own account, a plan that changed stops it, and disk checkpoints do not consume resident cache slots", async (t) => {
  const root = await folder(t);
  const invoker = fakeInvoker(listHandlers({ "power-bi/11": () => completed({ value: reports }), "power-bi/12": () => completed(null) }));
  const first = await instance(root, invoker);
  const runs = [];
  for (let count = 0; count < limits.run_cache_target; count += 1) runs.push(await first.start());
  await first.runner.idle();
  const stored = await record(root, runs[1].run_id);
  await writeFile(join(root, runs[1].run_id, disk.run_file), JSON.stringify({ ...stored, plan_sha256: "0".repeat(64) }));
  await shutDown(first);
  const second = await instance(root, invoker);
  await assert.rejects(second.call({ run_id: runs[2].run_id, status: true }, otherContext), { code: "run_unknown" });
  const changed = await second.call({ run_id: runs[1].run_id, status: true });
  assert.deepEqual([changed.status, changed.error.code], ["stopped", "plan_changed"]);
  await second.start();
  await second.runner.idle();
  assert.ok((await readdir(root)).includes(runs[0].run_id));
  await second.call({ run_id: runs[0].run_id, status: true });
  await second.runner.idle();
  assert.equal((await second.call({ run_id: runs[0].run_id, status: true })).status, "needs_confirmation");
  assert.equal((await readdir(root)).length, limits.run_cache_target + 1);
});

test("a write the service had accepted and was still running when the server ended is uncertain after the restart and is never offered again", async (t) => {
  const root = await folder(t);
  const invoker = fakeInvoker(listHandlers({
    "power-bi/11": () => completed({ value: reports }),
    "power-bi/12": (values, _count, entry) => values["path:reportId"] === "m-1" ? { status: "in_progress", sent: true, http_status: 202, continuation: { composed: entry, status: 202, operation_id: "op-1" } } : completed(null),
    resume: (next) => ({ status: "in_progress", sent: true, http_status: 202, continuation: next }),
  }));
  const first = await instance(root, invoker);
  const started = await first.start();
  await first.runner.idle();
  const waiting = await first.call({ run_id: started.run_id, status: true });
  await first.call({ run_id: started.run_id, confirm: waiting.confirmation.digest });
  while (!(await lines(root, started.run_id)).some((line) => line.event === disk.events.settled && line.item === 1)) await new Promise((resolve) => setTimeout(resolve, 5));
  first.runner.close();
  await first.runner.idle();
  await shutDown(first);
  const second = await instance(root, invoker);
  const stopped = await second.call({ run_id: started.run_id, status: true });
  assert.deepEqual([stopped.status, stopped.error.code], ["stopped", limits.uncertain_reason]);
  await second.runner.idle();
  await assert.rejects(second.call({ run_id: started.run_id, continue: true }), { code: "run_not_waiting" });
  assert.deepEqual(sentTo(invoker, "power-bi/12").filter((entry) => !entry.resumed).map((entry) => entry.values["path:reportId"]), ["m-0", "m-1"]);
});

test("after a restart, a record passed over under the choice to carry on is not sent again, and without that choice a refused record ends the run", async (t) => {
  const three = [...reports, { id: "m-2", name: "Report 2" }];
  const refused = { status: "refused", sent: true, http_status: 403, error: { code: "api_error_response", http_status: 403, error_code: "InsufficientPrivileges" } };
  const root = await folder(t);
  const invoker = fakeInvoker(listHandlers({ "power-bi/11": () => completed({ value: three }), "power-bi/12": (values) => values["path:reportId"] === "m-1" ? refused : completed(null) }));
  const first = await instance(root, invoker);
  const started = await first.start();
  await first.runner.idle();
  const waiting = await first.call({ run_id: started.run_id, status: true });
  await first.call({ run_id: started.run_id, confirm: waiting.confirmation.skip_failures });
  await first.runner.idle();
  assert.deepEqual(sentTo(invoker, "power-bi/12").map((entry) => entry.values["path:reportId"]), ["m-0", "m-1", "m-2"]);
  const kept = (await lines(root, started.run_id)).filter((line) => !(line.item === 2 && line.step === "g1"));
  const stored = await record(root, started.run_id);
  assert.equal(stored.on_failure, "skip");
  const rewrite = async (fields) => {
    await writeFile(join(root, started.run_id, disk.progress_file), kept.map((line) => JSON.stringify(line)).join(disk.line_end) + disk.line_end);
    await writeFile(join(root, started.run_id, disk.run_file), JSON.stringify({ ...stored, status: running, ...fields }));
  };
  await rewrite({});
  await shutDown(first);
  const second = await instance(root, invoker);
  assert.equal((await second.call({ run_id: started.run_id, status: true })).status, running);
  await second.runner.idle();
  const renewed = await second.call({ run_id: started.run_id, status: true });
  assert.equal(renewed.status, "needs_confirmation");
  assert.deepEqual(writeRows(renewed).map((shown) => shown.body["path:reportId"]), ["m-2"]);
  await second.call({ run_id: started.run_id, confirm: renewed.confirmation.digest });
  await second.runner.idle();
  assert.equal((await second.call({ run_id: started.run_id, status: true })).on_failure, undefined);
  assert.equal((await record(root, started.run_id)).on_failure, "skip");
  assert.deepEqual(sentTo(invoker, "power-bi/12").map((entry) => entry.values["path:reportId"]), ["m-0", "m-1", "m-2", "m-2"]);
  const { on_failure: _skip, ...plain } = stored;
  await rewrite({ ...plain, status: running, on_failure: undefined });
  await shutDown(second);
  const third = await instance(root, invoker);
  const ended = await third.call({ run_id: started.run_id, status: true });
  assert.deepEqual([ended.status, ended.error.code], ["failed", "refused"]);
  await third.runner.idle();
  assert.equal(sentTo(invoker, "power-bi/12").length, 4);
});

for (const restart of [false, true]) for (const changed of [false, true]) {
  test(`an overnight approval review survives with restart=${restart} and changed targets=${changed}`, async (t) => {
    let time = 0;
    let current = reports;
    const root = await folder(t);
    const invoker = fakeInvoker(listHandlers({ "power-bi/11": () => completed({ value: current }), "power-bi/12": () => completed(null) }));
    let server = await instance(root, invoker, () => time);
    const started = await server.start(deleteGoal, deleteAll, { start_token: "overnight" });
    const id = started.run_id;
    await server.runner.idle();
    const before = await server.call({ run_id: id, status: true });
    assert.equal(before.status, "needs_confirmation");
    if (restart) await shutDown(server);
    time += 24 * 60 * 60 * 1000;
    if (changed) current = [reports[1], { id: "added", name: "New report" }];
    if (restart) server = await instance(root, invoker, () => time);
    await assert.rejects(server.call({ run_id: id, status: true }, otherContext), { code: "run_unknown" });
    assert.ok((await readdir(root)).includes(id));
    const readsBefore = sentTo(invoker, "power-bi/11").length;
    await Promise.all([server.call({ run_id: id, status: true }), server.call({ run_id: id, status: true })]);
    await server.runner.idle();
    const renewed = await server.call({ run_id: id, status: true });
    assert.equal(sentTo(invoker, "power-bi/11").length, readsBefore + 1);
    assert.equal(renewed.status, "needs_confirmation", JSON.stringify(renewed.error));
    assert.equal(renewed.run_id, id);
    assert.equal((await server.start(deleteGoal, deleteAll, { start_token: "overnight" })).run_id, id);
    const replaced = restart || changed;
    assert.equal(renewed.confirmation.digest !== before.confirmation.digest, replaced);
    assert.equal(renewed.confirmation.skip_failures !== before.confirmation.skip_failures, replaced);
    const targets = writeRows(renewed).map((entry) => entry.body["path:reportId"]);
    assert.deepEqual(targets, current.map((r) => r.id));
    for (const stale of replaced ? [before.confirmation.digest, before.confirmation.skip_failures] : []) {
      await assert.rejects(server.call({ run_id: id, confirm: stale }), { code: "confirmation_mismatch" });
    }
    assert.equal(sentTo(invoker, "power-bi/12").length, 0);
    await server.call({ run_id: id, confirm: replaced ? renewed.confirmation.digest : before.confirmation.skip_failures });
    await server.runner.idle();
    assert.equal((await server.call({ run_id: id, status: true })).status, "completed");
    assert.deepEqual(sentTo(invoker, "power-bi/12").map((entry) => entry.values["path:reportId"]), targets);
    await shutDown(server);
  });
}

test("a run another live MCP process carries is not taken up by this one, its folder is never removed by this one, and once that process lets it go it is taken up here", async (t) => {
  const root = await folder(t);
  const held = gate();
  const invoker = fakeInvoker(listHandlers({ "power-bi/11": () => completed({ value: reports }), "power-bi/12": async () => { await held.opened; return completed(null); } }));
  const first = await instance(root, invoker);
  const started = await first.start(deleteGoal, deleteAll, { start_token: "shared" });
  await first.runner.idle();
  const waiting = await first.call({ run_id: started.run_id, status: true });
  await first.call({ run_id: started.run_id, confirm: waiting.confirmation.digest });
  const second = await instance(root, invoker);
  await assert.rejects(second.call({ run_id: started.run_id, status: true }), { code: "run_held_elsewhere" });
  await assert.rejects(second.start(deleteGoal, deleteAll, { start_token: "shared" }), { code: "run_held_elsewhere" });
  for (let count = 0; count < limits.run_cache_target; count += 1) await second.start();
  await second.runner.idle();
  assert.ok((await readdir(root)).includes(started.run_id));
  held.open();
  await first.runner.idle();
  assert.equal((await first.call({ run_id: started.run_id, status: true })).status, "completed");
  first.runner.close();
  while ((await readdir(join(root, started.run_id))).includes(disk.holder_file)) await new Promise((resolve) => setTimeout(resolve, 5));
  const third = await instance(root, invoker);
  assert.equal((await third.call({ run_id: started.run_id, status: true })).status, "completed");
  assert.equal(sentTo(invoker, "power-bi/12").length, reports.length);
});

test("a run whose holder is a process that has ended is taken up by the next process that asks for it", async (t) => {
  const root = await folder(t);
  const invoker = fakeInvoker(listHandlers({ "power-bi/11": () => completed({ value: reports }), "power-bi/12": () => completed(null) }));
  const first = await instance(root, invoker);
  const started = await first.start();
  await first.runner.idle();
  const ended = spawnSync(process.execPath, ["-e", ""]).pid;
  await writeFile(join(root, started.run_id, disk.holder_file), JSON.stringify({ pid: ended, instance: "ended" }));
  await shutDown(first);
  const second = await instance(root, invoker);
  assert.equal((await second.call({ run_id: started.run_id, status: true })).status, running);
  const holder = JSON.parse(await readFile(join(root, started.run_id, disk.holder_file), "utf8"));
  assert.deepEqual([holder.pid, holder.instance === "ended"], [process.pid, false]);
  await second.runner.idle();
  await shutDown(second);
  await shutDown(first);
});

test("a write whose follow was cut when the server ended, the service having accepted it, stops the run as uncertain after the restart and the run goes no further", async (t) => {
  const root = await folder(t);
  const invoker = fakeInvoker(listHandlers({ "power-bi/11": () => completed({ value: reports }), "power-bi/12": () => completed(null) }));
  const send = invoker.send;
  invoker.send = async (entry, as, cut) => {
    if (entry.display?.body?.["path:reportId"] !== "m-0") return send(entry, as, cut);
    await send(entry, as, cut);
    await new Promise((resolve) => { if (cut.aborted) resolve(); else cut.addEventListener("abort", resolve, { once: true }); });
    return { status: "in_progress", sent: true, http_status: 202, error: { code: "operation_cancelled" } };
  };
  const first = await instance(root, invoker);
  const started = await first.start();
  await first.runner.idle();
  const waiting = await first.call({ run_id: started.run_id, status: true });
  await first.call({ run_id: started.run_id, confirm: waiting.confirmation.digest });
  while (!(await lines(root, started.run_id)).some((line) => line.event === disk.events.sending)) await new Promise((resolve) => setTimeout(resolve, 5));
  await shutDown(first);
  assert.equal((await record(root, started.run_id)).status, running);
  invoker.send = send;
  const second = await instance(root, invoker);
  const stopped = await second.call({ run_id: started.run_id, status: true });
  assert.deepEqual([stopped.status, stopped.error.code], ["stopped", limits.uncertain_reason]);
  await second.runner.idle();
  assert.deepEqual(sentTo(invoker, "power-bi/12").map((entry) => entry.values["path:reportId"]), ["m-0"]);
});

test("a write not sent because the sign-in could not be used is not uncertain after a restart: the run waits for continue and confirms that write again", async (t) => {
  const root = await folder(t);
  let signedIn = false;
  const invoker = fakeInvoker(listHandlers({ "power-bi/11": () => completed({ value: reports }), "power-bi/12": (values) => values["path:reportId"] === "m-1" && !signedIn ? { status: "refused", sent: false, error: { code: "delegated_identity_unavailable" } } : completed(null) }));
  const first = await instance(root, invoker);
  const started = await first.start();
  await first.runner.idle();
  const waiting = await first.call({ run_id: started.run_id, status: true });
  await first.call({ run_id: started.run_id, confirm: waiting.confirmation.digest });
  await first.runner.idle();
  assert.equal((await first.call({ run_id: started.run_id, status: true })).status, "paused");
  await shutDown(first);
  signedIn = true;
  const second = await instance(root, invoker);
  const reloaded = await second.call({ run_id: started.run_id, status: true });
  assert.deepEqual([reloaded.status, reloaded.error.code], ["paused", "delegated_identity_unavailable"]);
  await second.call({ run_id: started.run_id, continue: true });
  await second.runner.idle();
  const renewed = await second.call({ run_id: started.run_id, status: true });
  assert.equal(renewed.status, "needs_confirmation", JSON.stringify(renewed.error));
  await second.call({ run_id: started.run_id, confirm: renewed.confirmation.digest });
  await second.runner.idle();
  assert.equal((await second.call({ run_id: started.run_id, status: true })).status, "completed");
  assert.deepEqual(sentTo(invoker, "power-bi/12").map((entry) => entry.values["path:reportId"]), ["m-0", "m-1", "m-1"]);
});

test("independent report and connection writes retain their own targets, approvals and outcomes after restart", async (t) => {
  const root = await folder(t);
  const connections = [{ id: reports[0].id, displayName: reports[0].name }];
  const invoker = fakeInvoker(listHandlers({
    "power-bi/11": () => completed({ value: reports }),
    "power-bi/12": () => completed(null),
    "fabric/70": () => completed({ value: connections }),
    "fabric/71": () => completed(null),
  }));
  const first = await instance(root, invoker);
  const goal = { operations: ["power-bi/12", "fabric/71"] };
  const answers = { ...deleteAll, "g2/path_parameters:connectionId": { set: "all" } };
  const { run_id } = await first.start(goal, answers);
  await first.runner.idle();
  const pending = await first.call({ run_id, status: true });
  assert.equal(pending.status, "needs_confirmation");
  assert.deepEqual(pending.confirmation.sets.map((set) => set.count), [2, 1]);
  const page = await first.call({ run_id, read: { targets: true, offset: 1, limit: 2 } });
  assert.equal(page.total, 3);
  assert.deepEqual(page.targets.map((row) => [row.set, row.id]), [
    ["g1/path_parameters:reportId", reports[1].id], ["g2/path_parameters:connectionId", connections[0].id],
  ]);
  assert.deepEqual(sentTo(invoker, "power-bi/12"), []);
  assert.deepEqual(sentTo(invoker, "fabric/71"), []);
  await first.call({ run_id, confirm: pending.confirmation.digest });
  await first.runner.idle();
  const done = await first.call({ run_id, status: true });
  assert.equal(done.status, "completed");
  assert.deepEqual(done.counts.records, { completed: 3 });
  assert.deepEqual(itemRows(done).map((item) => [item.set, item.outcome]), [["g1/path_parameters:reportId", "completed"], ["g1/path_parameters:reportId", "completed"], ["g2/path_parameters:connectionId", "completed"]]);
  const writes = () => invoker.sent.filter((call) => ["power-bi/12", "fabric/71"].includes(call.id)).map((call) => [call.id, call.values["path:reportId"] ?? call.values["path:connectionId"]]);
  const expected = [["power-bi/12", reports[0].id], ["power-bi/12", reports[1].id], ["fabric/71", connections[0].id]];
  assert.deepEqual(writes(), expected);
  await shutDown(first);
  const second = await instance(root, invoker);
  try {
    const restored = await second.call({ run_id, status: true });
    assert.equal(restored.status, "completed");
    assert.deepEqual(itemRows(restored), itemRows(done));
    assert.deepEqual(writes(), expected);
  } finally { await shutDown(second); }
});

test("expiration removal rechecks queued snapshots and preserves existing holds when the deadline changes", async (t) => {
  const root = await folder(t);
  const runs = createRunDisk(root, 20);
  t.after(() => runs.releaseAll());
  const id = "expiration-recheck";
  const snapshot = (stopped_at) => ({ run_id: id, owner: "owner", goal: {}, answers: {}, projection: {}, plan_sha256: "plan", status: "completed", written_at: 0, stopped_at });
  await runs.record(id, () => snapshot(0));
  for (const held of [false, true]) {
    if (held) assert.equal(await runs.hold(id), true);
    const writing = runs.record(id, () => snapshot(20));
    const removing = runs.remove(id, 20);
    await Promise.all([writing, removing]);
    assert.equal((await runs.load(id)).record.stopped_at, 20);
    assert.equal((await readdir(join(root, id))).includes(disk.holder_file), held);
  }
  const other = createRunDisk(root, 20);
  t.after(() => other.releaseAll());
  await other.remove(id, 40);
  assert.ok((await readdir(root)).includes(id));
  await runs.remove(id, 40);
  assert.equal((await readdir(root)).includes(id), false);
  await runs.record(id, () => snapshot(0));
  assert.equal(await other.hold(id), true);
  await other.releaseAll();
  await runs.remove(id, 20);
  assert.equal((await readdir(root)).includes(id), false);
});
