import assert from "node:assert/strict";
import test from "node:test";
import { buildPlan, parsePlanRequest } from "../dist/src/planning/index.js";
import { readFile } from "node:fs/promises";
import { context, listHandlers, otherContext, planningCorpus } from "./fixtures/chains.mjs";
import { signal, setup, goal } from "./support/run-scenarios.mjs";

const tools = JSON.parse(await readFile(new URL("../config/tools.json", import.meta.url), "utf8"));

const abc = { "g1/path_parameters:workspaceId": { match: { displayName: "ABC" } } };

test("a run belongs to the account that started it and an open plan is refused", async () => {
  const { start, call, runner } = setup(listHandlers());
  const result = await start(goal(["fabric/2"]), abc);
  await assert.rejects(call({ run_id: result.run_id, read: { items: true } }, otherContext), { code: "run_unknown" });
  const open = await buildPlan(planningCorpus(), parsePlanRequest({ goal: goal(["fabric/3"]) }));
  await assert.rejects(runner.handle({ goal: goal(["fabric/3"]) }, context, signal), { code: "plan_not_runnable" });
  await assert.rejects(call({ run_id: result.run_id, confirm: "0".repeat(64), continue: true }), { code: "run_request_invalid" });
});

test("a run starts from its goal and answers", async () => {
  const { runner } = setup(listHandlers());
  const plan = await buildPlan(planningCorpus(), parsePlanRequest({ goal: goal(["fabric/2"]), answers: abc }));
  await assert.rejects(runner.handle({}, context, signal), { code: "run_request_invalid" });
  const started = await runner.handle({ goal: goal(["fabric/2"]), answers: abc }, context, signal);
  assert.equal(started.status, "completed");
});
