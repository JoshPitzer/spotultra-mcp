import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { operationHandlers } from "../dist/src/server/operations.js";
import { createRunner, createRunStore } from "../dist/src/runs/index.js";
import { context } from "./fixtures/chains.mjs";
import { corpusRuntime, json, signal } from "./support/corpus.mjs";
import { settledRun, settledRunner } from "./support/runs.mjs";

const workspace = "00000000-0000-0000-0000-00000000000a";
const report = "00000000-0000-0000-0000-00000000000b";
const goal = { operations: ["power-bi/207"], need: { said: `export report ${report} in workspace ${workspace} with parameter Region West, as PDF or PNG` } };
const person = (said, rest) => ({ from: "person", said, ...rest });
const parameters = [{ name: "Region", value: "West" }];

const reply = async (url, init) => init?.method === undefined || init.method === "GET" ? json({ id: report, name: "Weekly", reportType: "PaginatedReport" }) : json({ error: { code: "NotStubbed" } }, 404);
const answers = {
  "g1/path_parameters:groupId": person(`workspace ${workspace}`, { id: workspace }),
  "g1/path_parameters:reportId": person(`report ${report}`, { id: report }),
  "g1/body:format": person("as PDF", { value: "PDF" }),
  "g1/body:paginatedReportConfiguration.parameterValues": person("parameter Region West", { each: parameters }),
};

test("a run that takes more answers keeps the element answers it started with, and plans again with them", async (t) => {
  const runtime = await corpusRuntime(t, reply);
  const plan = await operationHandlers.operation_plan(runtime, { goal, answers });
  assert.equal(plan.runnable, true, JSON.stringify(plan.questions));
  const pending = await settledRun(runtime, { goal, answers, plan_sha256: plan.plan_sha256 }, signal);
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.stop ?? pending.questions));
  const changed = await settledRun(runtime, { run_id: pending.run_id, answers: { "g1/body:format": person("as PNG", { value: "PNG" }) } }, signal);
  assert.equal(changed.status, "needs_confirmation", JSON.stringify(changed.stop ?? changed.questions));
  const replanned = await operationHandlers.operation_plan(runtime, { goal, answers: { ...answers, "g1/body:format": person("as PNG", { value: "PNG" }) } });
  assert.equal(changed.plan_sha256, replanned.plan_sha256);
  assert.notEqual(changed.plan_sha256, pending.plan_sha256);
});

test("a saved run with element answers is restored after a restart and plans again with them", async (t) => {
  const runs_root = await mkdtemp(join(tmpdir(), "run-answer-merge-"));
  let first;
  let second;
  t.after(async () => { await first?.close(); await second?.close(); await rm(runs_root, { recursive: true, force: true }); });
  first = await corpusRuntime(t, reply, { runs_root });
  const plan = await operationHandlers.operation_plan(first, { goal, answers });
  const pending = await settledRun(first, { goal, answers, plan_sha256: plan.plan_sha256 }, signal);
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.stop ?? pending.questions));
  await first.close();
  second = await corpusRuntime(t, reply, { runs_root });
  const restored = await settledRun(second, { run_id: pending.run_id, status: true }, signal);
  assert.equal(restored.status, "needs_confirmation", JSON.stringify(restored.stop ?? restored.questions));
  assert.equal(restored.plan_sha256, pending.plan_sha256);
});

test("an approval given after a long pause rechecks the run with its element answers and goes on", async (t) => {
  const runtime = await corpusRuntime(t, async (url, init) => init?.method === undefined || init.method === "GET" ? json({ id: report, name: "Weekly", reportType: "PaginatedReport" }) : json({ id: "job", status: "Succeeded" }));
  const limits = JSON.parse(await readFile(new URL("../config/runs/limits.json", import.meta.url), "utf8"));
  let time = 1000;
  const runner = settledRunner(createRunner({ corpus: runtime.planning, invoker: runtime.executor.invoker, store: createRunStore(() => time), sleep: async () => {}, now: () => time }));
  const plan = await operationHandlers.operation_plan(runtime, { goal, answers });
  const pending = await runner.handle({ goal, answers, plan_sha256: plan.plan_sha256 }, context, signal);
  assert.equal(pending.status, "needs_confirmation", JSON.stringify(pending.stop ?? pending.questions));
  time += limits.review_recheck_ms + 1;
  const approved = await runner.handle({ run_id: pending.run_id, confirm: pending.confirmation.digest }, context, signal);
  assert.equal(approved.stop, undefined, JSON.stringify(approved.stop));
  assert.ok(["completed", "needs_confirmation"].includes(approved.status), approved.status);
  assert.equal(approved.plan_sha256, pending.plan_sha256);
});
