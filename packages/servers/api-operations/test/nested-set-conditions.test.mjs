import assert from "node:assert/strict";
import test from "node:test";
import { operationHandlers } from "../dist/src/server/operations.js";
import { corpusRuntime, signal } from "./support/corpus.mjs";
import { contractOf, liveOperations } from "./support/generate.mjs";
import { fakeService } from "./support/service.mjs";
import { settledRun } from "./support/runs.mjs";

const outer = "g1/path_parameters:workspaceId";
const inner = "g1/path_parameters:itemId";
const itemPath = "/v1/workspaces/{workspaceId}/items/{itemId}";
const answers = { [outer]: { set: { where: { displayName: { contains: "a" } } } }, [inner]: { set: { where: { displayName: { contains: "e" } } } } };
const nested = (method) => liveOperations.filter((id) => contractOf(id).method === method && contractOf(id).path.startsWith(itemPath));
const echoed = (holder) => Object.keys(holder?.conditions_read_as ?? {}).sort();

test("a read over a set inside a set echoes the conditions of both sets, and the plan and the run echo the same refs", async (t) => {
  const api = await corpusRuntime(t, fakeService([]));
  let proven = 0;
  for (const id of nested("GET")) {
    const goal = { operations: [id] };
    let plan;
    try { plan = await operationHandlers.operation_plan(api, { goal, answers }); } catch { continue; }
    if (!plan.runnable) continue;
    assert.deepEqual(echoed(plan), [inner, outer].sort(), `${id}: the plan echoes both sets`);
    const run = await settledRun(api, { goal, answers }, signal);
    if (run.status !== "completed") continue;
    assert.deepEqual(echoed(run), echoed(plan), `${id}: the run echoes the refs the plan echoes: ${JSON.stringify(run.conditions_read_as)}`);
    proven += 1;
  }
  t.diagnostic(`${proven} operations proven`);
  assert.ok(proven >= 3, `${proven} proven`);
});

test("the confirmation of a write over a set inside a set echoes the conditions of both sets", async (t) => {
  const api = await corpusRuntime(t, fakeService([]));
  let proven = 0;
  for (const id of nested("DELETE")) {
    const goal = { operations: [id] };
    let run;
    try { run = await settledRun(api, { goal, answers }, signal); } catch { continue; }
    if (run.status !== "needs_confirmation") continue;
    assert.deepEqual(echoed(run.confirmation.set ?? run.confirmation), [inner, outer].sort(), `${id}: ${JSON.stringify(run.confirmation).slice(0, 400)}`);
    proven += 1;
  }
  t.diagnostic(`${proven} operations proven`);
  assert.ok(proven >= 1, `${proven} proven`);
});
