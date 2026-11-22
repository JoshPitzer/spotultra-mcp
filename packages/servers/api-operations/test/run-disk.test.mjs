import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildPlan, parsePlanRequest } from "../dist/src/planning/index.js";
import { createRunDisk, createRunner, createRunStore, removeExpired } from "../dist/src/runs/index.js";
import { completed, context, fakeInvoker, listHandlers, planningCorpus } from "./fixtures/chains.mjs";
import { running } from "./support/runs.mjs";

const signal = new AbortController().signal;
const limits = JSON.parse(await readFile(new URL("../config/runs/limits.json", import.meta.url), "utf8"));
const disk = JSON.parse(await readFile(new URL("../config/runs/disk.json", import.meta.url), "utf8"));
const reports = [{ id: "m-0", name: "Report 0" }, { id: "m-1", name: "Report 1" }];
const deleteGoal = { operations: ["power-bi/12"], need: { said: "delete every report in workspace ABC" } };
const deleteAll = {
  "g1/path_parameters:groupId": { from: "person", said: "in workspace ABC", match: { name: "ABC" } },
  "g1/path_parameters:reportId": { from: "person", said: "every report", set: "all" },
};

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
  const store = createRunStore(now, (id) => { removals.push(runs.remove(id)); });
  const runner = createRunner({ corpus, invoker, store, disk: runs, sleep: async () => {}, ...(now === undefined ? {} : { now }) });
  async function start(answers = deleteAll) {
    const plan = await buildPlan(corpus, parsePlanRequest({ goal: deleteGoal, answers }));
    return runner.handle({ plan_sha256: plan.plan_sha256, goal: deleteGoal, answers }, context, signal);
  }
  const call = (request) => runner.handle(request, context, signal);
  return { root, runs, removals, invoker, runner, start, call };
}

async function lines(root, id) {
  return (await readFile(join(root, id, disk.progress_file), "utf8")).trim().split(disk.line_end).map((line) => JSON.parse(line));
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
  assert.deepEqual([stored.status, stored.plan_sha256, stored.goal.need.said, typeof stored.stopped_at], ["needs_confirmation", waiting.plan_sha256, deleteGoal.need.said, "number"]);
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
  const started = await start({ ...deleteAll, "g1/path_parameters:groupId": { from: "person", said: "in workspace ABD", match: { name: "ABD" } } });
  await runner.idle();
  const asked = await call({ run_id: started.run_id, status: true });
  assert.equal(asked.status, "needs_answer");
  const tokens = JSON.parse(await readFile(join(root, started.run_id, disk.tokens_file), "utf8"));
  const candidates = asked.questions[0].facts.candidates;
  assert.ok(candidates.length > 0);
  for (const candidate of candidates) assert.equal(tokens[candidate.token].name, candidate.name);
  assert.deepEqual((await record(root, started.run_id)).questions, asked.questions);
});

test("a run's folder is removed when the run is dropped for a new one, and at start the folders of runs whose time has passed are removed", async (t) => {
  let time = 0;
  const { root, runs, removals, runner, start } = await setup(t, { now: () => time });
  const first = await start();
  await runner.idle();
  for (let count = 1; count < limits.max_runs; count += 1) await start();
  await runner.idle();
  assert.ok((await readdir(root)).includes(first.run_id));
  await start();
  await runner.idle();
  await Promise.all(removals);
  assert.equal((await readdir(root)).includes(first.run_id), false);
  const held = await readdir(root);
  assert.equal(held.length, limits.max_runs);
  await removeExpired(runs, time + limits.run_ttl_ms - 1);
  assert.equal((await readdir(root)).length, limits.max_runs);
  await removeExpired(runs, time + limits.run_ttl_ms);
  assert.deepEqual(await readdir(root), []);
});

test("closing the server while a run works leaves it recorded as running", async (t) => {
  const { root, invoker, runner, start } = await setup(t);
  invoker.send = async (_entry, _as, cut) => new Promise((_, reject) => cut.addEventListener("abort", () => reject(cut.reason), { once: true }));
  const started = await start();
  runner.close();
  await runner.idle();
  assert.equal((await record(root, started.run_id)).status, running);
});
